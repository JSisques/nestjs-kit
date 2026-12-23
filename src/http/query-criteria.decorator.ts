import { parseCriteria, type IParseCriteriaOptions } from '@jsisques/ddd-kit/transport';
import { createParamDecorator, type ExecutionContext } from '@nestjs/common';

const criteriaOfQuery = createParamDecorator((options: IParseCriteriaOptions, context: ExecutionContext) => {
  const request = context.switchToHttp().getRequest<{ originalUrl?: string; url: string }>();
  // The raw query string: each framework parses brackets with its own rules.
  const url = request.originalUrl ?? request.url;
  const start = url.indexOf('?');
  return parseCriteria(start < 0 ? '' : url.slice(start), options);
});

/** The `Criteria` that `parseCriteria` reads from the query string of the request. */
export const QueryCriteria = (options: IParseCriteriaOptions): ParameterDecorator => criteriaOfQuery(options);
