import { FILTER_OPERATOR, SORT_DIRECTION, type FilterValue as Value } from '@jsisques/ddd-kit/domain';
import type { IGraphQLCriteriaInput, IGraphQLFilterInput, IGraphQLPaginationInput, IGraphQLSortInput } from '@jsisques/ddd-kit/graphql';
import { Field, InputType, Int, registerEnumType } from '@nestjs/graphql';
import { GraphQLScalarType } from 'graphql';

// The names of the enums are the values that ddd-kit reads.
const enumOf = <T extends string>(values: readonly T[]) => Object.fromEntries(values.map((value) => [value, value])) as Record<T, T>;

const FilterOperator = enumOf(FILTER_OPERATOR);
const SortDirection = enumOf(SORT_DIRECTION);
registerEnumType(FilterOperator, { name: 'FilterOperator' });
registerEnumType(SortDirection, { name: 'SortDirection' });

// Lets everything through: toCriteria checks it. The default parseLiteral reads lists and variables.
const FilterValue = new GraphQLScalarType({ name: 'FilterValue' });

@InputType()
export class FilterInput implements IGraphQLFilterInput {
  @Field(() => String)
  field!: string;

  @Field(() => FilterOperator)
  operator!: string;

  @Field(() => FilterValue, { nullable: true })
  value!: Value;
}

@InputType()
export class SortInput implements IGraphQLSortInput {
  @Field(() => String)
  field!: string;

  @Field(() => SortDirection)
  direction!: string;
}

@InputType()
export class PaginationInput implements IGraphQLPaginationInput {
  @Field(() => Int, { nullable: true })
  page?: number | null;

  @Field(() => Int, { nullable: true })
  pageSize?: number | null;
}

@InputType()
export class CriteriaInput implements IGraphQLCriteriaInput {
  @Field(() => [FilterInput], { nullable: true })
  filters?: FilterInput[] | null;

  @Field(() => [SortInput], { nullable: true })
  sorts?: SortInput[] | null;

  @Field(() => PaginationInput, { nullable: true })
  pagination?: PaginationInput | null;
}
