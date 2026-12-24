import type { IParseCriteriaOptions } from '@jsisques/ddd-kit/transport';
import { toCriteria, type IGraphQLCriteriaInput } from '@jsisques/ddd-kit/graphql';
import { Args } from '@nestjs/graphql';

import { CriteriaInput } from './criteria.input.js';

/** The `criteria` argument of a query, as the `Criteria` that `toCriteria` builds, with its fields checked. */
export const CriteriaArg = (options: IParseCriteriaOptions): ParameterDecorator => {
  const argument = Args(
    'criteria',
    { type: () => CriteriaInput, nullable: true },
    {
      transform: (input: IGraphQLCriteriaInput | null | undefined) => {
        const criteria = toCriteria(input ?? {}, options);
        options.fields.assertAllowed(criteria);
        return criteria;
      },
    },
  );
  return (target, key, index) => {
    // The global pipes run first, on the input. A ValidationPipe would take it for a Criteria, and with `whitelist`
    // drop its filters in silence. It leaves an Object alone.
    const types = key === undefined ? undefined : (Reflect.getMetadata('design:paramtypes', target, key) as unknown[] | undefined);
    if (types) types[index] = Object;
    argument(target, key, index);
  };
};
