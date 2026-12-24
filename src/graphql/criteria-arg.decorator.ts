import type { IParseCriteriaOptions } from '@jsisques/ddd-kit/transport';
import { toCriteria, type IGraphQLCriteriaInput } from '@jsisques/ddd-kit/graphql';
import { Args } from '@nestjs/graphql';

import { CriteriaInput } from './criteria.input.js';

/** The `criteria` argument of a query, as the `Criteria` that `toCriteria` builds, with its fields checked. */
export const CriteriaArg = (options: IParseCriteriaOptions): ParameterDecorator =>
  Args(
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
