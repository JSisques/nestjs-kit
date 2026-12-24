import type { ApolloServerPlugin, BaseContext } from '@apollo/server';
import { ApolloServerErrorCode } from '@apollo/server/errors';
import { getArgumentValues, getVariableValues, GraphQLError, isInterfaceType, type GraphQLSchema } from 'graphql';
import { fieldExtensionsEstimator, getComplexity, type ComplexityEstimatorArgs } from 'graphql-query-complexity';

import { unwrap } from './format-errors.js';

const declared = fieldExtensionsEstimator();

/** The cost of a field, with that of its selection. */
const costIn =
  (schema: GraphQLSchema, variables: Record<string, unknown>) =>
  (args: ComplexityEstimatorArgs): number => {
    const { type, field, node, childComplexity } = args;
    // Free: GraphiQL loads by introspection, and clients add __typename on their own.
    if (field.name.startsWith('__')) return 0;

    // Through an interface, the resolver that runs is that of an object, which may declare its own cost.
    const objects = isInterfaceType(type) ? schema.getPossibleTypes(type) : [];
    const candidates = objects.flatMap((object) => {
      const own = object.getFields()[field.name];
      // With its own arguments: an object can add some, or change their defaults.
      return own ? [{ ...args, type: object, field: own, args: getArgumentValues(own, node, variables) }] : [];
    });
    const costs = [args, ...candidates].map((candidate) => {
      const cost = declared(candidate);
      return typeof cost === 'number' && !Number.isNaN(cost) ? cost : childComplexity + 1;
    });
    // At least 1: the resolver runs, whatever a function makes of the arguments and of a selection that costs 0.
    return Math.max(1, ...costs);
  };

const refused = (message: string, extensions: Record<string, unknown>, source?: GraphQLError): GraphQLError =>
  new GraphQLError(message, {
    // What formatError reads to hide the message of what a scalar of the application threw.
    nodes: source?.nodes ?? null,
    originalError: source?.originalError ?? null,
    extensions: { ...extensions, http: { status: 400 } },
  });

/** Refuses an operation above the limit, before any resolver runs. */
export function complexityLimit(maxComplexity: number): ApolloServerPlugin<BaseContext> {
  return {
    requestDidStart: () =>
      Promise.resolve({
        // Not a validation rule: the variables are only known here.
        didResolveOperation: ({ schema, document, request, operation }) => {
          if (!operation) return Promise.resolve();
          // Not the name in the request, which can be an empty string.
          const operationName = operation.name?.value;
          const variables = request.variables ?? {};
          // Without `coerced` they are wrong, and getComplexity says so.
          const { coerced = {} } = getVariableValues(schema, operation.variableDefinitions ?? [], variables);
          let complexity: number;
          try {
            complexity = getComplexity({
              schema,
              query: document,
              variables,
              ...(operationName === undefined ? {} : { operationName }),
              estimators: [costIn(schema, coerced)],
            });
          } catch (error) {
            if (!(error instanceof GraphQLError)) throw error;
            // Wrong variables, or too many nodes to count: never run it uncounted. Apollo would answer 500.
            const code = unwrap(error) instanceof GraphQLError ? { code: ApolloServerErrorCode.BAD_USER_INPUT, status: 400 } : {};
            throw refused(error.message, { ...code, ...error.extensions }, error);
          }
          if (complexity > maxComplexity) {
            const message = `The query has a complexity of ${complexity}, above the maximum of ${maxComplexity}`;
            throw refused(message, { code: 'QUERY_TOO_COMPLEX', status: 400 });
          }
          return Promise.resolve();
        },
      }),
  };
}
