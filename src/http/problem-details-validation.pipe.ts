import { InvalidRequestException, validateInput } from '@jsisques/ddd-kit/transport';
import { Injectable, StandardSchemaValidationPipe, type ArgumentMetadata } from '@nestjs/common';

type Issues = Parameters<NonNullable<NonNullable<ConstructorParameters<typeof StandardSchemaValidationPipe>[0]>['exceptionFactory']>>[0];

class SchemaIssues extends Error {
  constructor(readonly issues: Issues) {
    super('The schema found issues');
  }
}

/**
 * The `StandardSchemaValidationPipe` of NestJS, failing with every issue in an `InvalidRequestException`.
 * `HttpErrorsModule.forRoot` applies it to the whole application.
 */
@Injectable()
export class ProblemDetailsValidationPipe extends StandardSchemaValidationPipe {
  constructor() {
    super({ exceptionFactory: (issues) => new SchemaIssues(issues) });
  }

  override async transform<T = unknown>(value: T, metadata: ArgumentMetadata): Promise<T> {
    try {
      return await super.transform(value, metadata);
    } catch (error) {
      if (!(error instanceof SchemaIssues)) throw error;
      const { type, data } = metadata;
      if (type === 'body') {
        const issues = data === undefined ? error.issues : error.issues.map(({ message, path = [] }) => ({ message, path: [data, ...path] }));
        // validateInput writes the JSON Pointers, so it gets a schema that reports the issues already found.
        await validateInput({ '~standard': { version: 1, vendor: 'nestjs-kit', validate: () => ({ issues }) } }, value);
      }
      throw new InvalidRequestException(
        error.issues.map(({ message, path }) => {
          const first = path?.[0];
          const parameter = data ?? (typeof first === 'object' ? first.key : first);
          return { detail: message, ...(parameter === undefined ? {} : { parameter: String(parameter) }) };
        }),
      );
    }
  }
}
