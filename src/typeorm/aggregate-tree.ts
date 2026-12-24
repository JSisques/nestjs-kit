import type { EntityManager, EntityMetadata, ObjectLiteral } from 'typeorm';

import { copy, toRow } from './to-row.js';

type Relation = EntityMetadata['relations'][number];

/** A row of an aggregate, without its children. */
interface INode {
  readonly metadata: EntityMetadata;
  readonly row: ObjectLiteral;
  /** By relation; one that the model leaves out is not here. */
  readonly children: ReadonlyMap<Relation, readonly INode[]>;
}

const isOwned = (relation: Relation): boolean => relation.isOneToMany || relation.isOneToOneNotOwner;

/** Points `child` to its parent, through the relation and through the columns that the entity declares for it. */
const attach = (relation: Relation, parent: ObjectLiteral, child: ObjectLiteral): void => {
  const reference: ObjectLiteral = {};
  for (const column of relation.inverseRelation?.joinColumns ?? []) {
    const value: unknown = column.referencedColumn?.getEntityValue(parent);
    column.referencedColumn?.setEntityValue(reference, value);
    if (!column.isVirtual) column.setEntityValue(child, value);
  }
  // Replaced, not merged: the model may refer back to its parent.
  if (relation.inverseRelation) child[relation.inverseRelation.propertyName] = reference;
};

const toNode = (metadata: EntityMetadata, relations: readonly string[], model: object, parent?: [Relation, ObjectLiteral]): INode => {
  const row = copy(model);
  if (parent) attach(...parent, row);
  const owned = new Map<Relation, readonly object[]>();
  for (const relation of metadata.relations.filter(isOwned)) {
    const value: unknown = relation.getEntityValue(row);
    if (value === undefined) continue;
    if (!relations.includes(relation.propertyPath)) {
      throw new TypeError(`${metadata.name}.${relation.propertyPath} is not in the relations of its repository`);
    }
    owned.set(relation, (Array.isArray(value) ? value : [value]).filter((item) => item !== null) as object[]);
    delete row[relation.propertyName];
  }
  const children = new Map<Relation, readonly INode[]>();
  for (const [relation, items] of owned) {
    const prefix = `${relation.propertyPath}.`;
    const nested = relations.filter((path) => path.startsWith(prefix)).map((path) => path.slice(prefix.length));
    children.set(relation, items.map((item) => toNode(relation.inverseEntityMetadata, nested, item, [relation, row])));
  }
  return { metadata, row: toRow(metadata, row), children };
};

/**
 * Stores an aggregate row by row, level by level. The cascades of TypeORM are not used: they take a child from
 * another aggregate without an error, and delete one that moves to another parent.
 */
export class AggregateTree {
  private readonly root: INode;
  private readonly stored: INode | undefined;
  private readonly nodes: ReadonlyMap<string, INode>;

  /** `model` null removes the aggregate. */
  constructor(
    private readonly manager: EntityManager,
    metadata: EntityMetadata,
    relations: readonly string[],
    model: object | null,
    stored: object | null,
  ) {
    this.root = toNode(metadata, relations, model ?? {});
    this.stored = stored === null ? undefined : toNode(metadata, relations, stored);
    this.nodes = this.index(this.root);
  }

  /** Writes nothing when it rejects the children. */
  async save(): Promise<void> {
    await this.claimNewChildren();
    const removed = this.stored ? this.removed(this.stored, this.root) : [];
    // Before the new one, which its parent can only have once. The others go last: something of theirs may have moved.
    await this.remove(removed.filter(({ first }) => first));
    await this.write(this.root.metadata, [this.root]);
    await this.remove(removed.filter(({ first }) => !first));
  }

  async delete(): Promise<void> {
    if (this.stored) await this.remove([...this.removed(this.stored), { node: this.stored }]);
  }

  /** Locks the ids that this aggregate did not have, so that nobody else stores them meanwhile. */
  private async claimNewChildren(): Promise<void> {
    const own = this.stored && this.index(this.stored);
    const added = [...this.nodes].filter(([key]) => !own?.has(key)).sort(([a], [b]) => (a < b ? -1 : 1));
    if (added.length === 0) return;
    await this.manager.query('select pg_advisory_xact_lock(hashtextextended(key, 0)) from unnest($1::text[]) as key', [added.map(([key]) => key)]);
    for (const metadata of new Set(added.map(([, node]) => node.metadata))) {
      const ids = added.flatMap(([, node]) => (node.metadata === metadata ? [metadata.getEntityIdMap(node.row) ?? {}] : []));
      const taken = await this.manager.createQueryBuilder<ObjectLiteral>(metadata.target, 'child').withDeleted().whereInIds(ids).getOne();
      if (taken) throw new Error(`${metadata.name} ${this.idOf(metadata, taken)} belongs to another aggregate`);
    }
  }

  private async write(metadata: EntityMetadata, nodes: readonly INode[]): Promise<void> {
    if (nodes.length === 0) return;
    await this.manager.save(metadata.target, nodes.map(({ row }) => row));
    for (const { row, children } of nodes) {
      for (const [relation, items] of children) {
        // Again, because the database may have just generated the id of the parent.
        for (const item of items) attach(relation, row, item.row);
        await this.write(relation.inverseEntityMetadata, items);
      }
    }
  }

  /**
   * What is stored under `stored` and the aggregate no longer has, the deepest first. `model` is the same row in
   * the model, if it is there: a relation that it leaves out keeps its children.
   */
  private removed(stored: INode, model?: INode, first = false): { node: INode; first?: boolean }[] {
    return [...stored.children].flatMap(([relation, items]) => {
      if (model && !model.children.has(relation)) return [];
      return items.flatMap((node) => {
        const kept = this.nodes.get(this.keyOf(node));
        const early = first || (!kept && relation.isOneToOneNotOwner);
        return [...this.removed(node, kept, early), ...(kept ? [] : [{ node, first: early }])];
      });
    });
  }

  private async remove(removed: readonly { node: INode }[]): Promise<void> {
    for (const { node } of removed) {
      // Only its id: with its parent, a cascade would remove that one too.
      await this.manager.remove(node.metadata.target as string, node.metadata.getEntityIdMap(node.row));
    }
  }

  /** The children at every depth, by their id. Those whose id the database will generate are left out. */
  private index(root: INode): Map<string, INode> {
    const nodes = new Map<string, INode>();
    const visit = (node: INode): void => {
      for (const child of [...node.children.values()].flat()) {
        if (child.metadata.primaryColumns.every((column) => column.getEntityValue(child.row) !== undefined)) {
          const key = this.keyOf(child);
          if (nodes.has(key)) throw new Error(`${child.metadata.name} ${this.idOf(child.metadata, child.row)} is repeated in its aggregate`);
          nodes.set(key, child);
        }
        visit(child);
      }
    };
    visit(root);
    return nodes;
  }

  private keyOf({ metadata, row }: INode): string {
    return `${metadata.tablePath}:${this.idOf(metadata, row)}`;
  }

  /** As the database has it, so that the number 1 and the `1` of a bigint are the same. */
  private idOf(metadata: EntityMetadata, row: ObjectLiteral): string {
    const { driver } = this.manager.connection;
    return JSON.stringify(metadata.primaryColumns.map((column) => String(driver.preparePersistentValue(column.getEntityValue(row), column))));
  }
}
