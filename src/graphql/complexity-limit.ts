import type { ApolloServerPlugin, BaseContext } from '@apollo/server';
import { ApolloServerErrorCode } from '@apollo/server/errors';
import { GraphQLError } from 'graphql';
import { fieldExtensionsEstimator, getComplexity, simpleEstimator, type ComplexityEstimatorArgs } from 'graphql-query-complexity';

import { unwrap } from './format-errors.js';

const declared = fieldExtensionsEstimator();

const estimators = [
  // Free: GraphiQL loads by introspection, and clients add __typename on their own.
  ({ field }: ComplexityEstimatorArgs) => (field.name.startsWith('__') ? 0 : undefined),
  // Never negative: a page size of the client can make it so, and it would pay for the rest of the query.
  (args: ComplexityEstimatorArgs) => {
    const cost = declared(args);
    return typeof cost === 'number' ? Math.max(cost, 0) : undefined;
  },
  simpleEstimator({ defaultComplexity: 1 }),
];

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
          let complexity: number;
          try {
            complexity = getComplexity({
              schema,
              query: document,
              variables: request.variables ?? {},
              ...(operationName === undefined ? {} : { operationName }),
              estimators,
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
