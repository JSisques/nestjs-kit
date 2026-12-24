import type { EntityManager, EntityMetadata, ObjectLiteral } from 'typeorm';

/**
 * Throws when `row` holds a child that is stored under another parent, at any depth. `save` of TypeORM
 * would move it here, and the other aggregate would lose it without a change of its version.
 */
export const assertOwnsChildren = async (manager: EntityManager, metadata: EntityMetadata, row: ObjectLiteral): Promise<void> => {
  for (const relation of metadata.relations) {
    const related: unknown = relation.getEntityValue(row);
    const children = (Array.isArray(related) ? related : [related]).filter(
      (child): child is ObjectLiteral => typeof child === 'object' && child !== null,
    );
    const child = relation.inverseEntityMetadata;
    const parent = relation.inverseRelation?.joinColumns[0];
    if (children.length > 0 && parent?.referencedColumn && (relation.isOneToMany || relation.isOneToOneNotOwner)) {
      // Without an id, or with one that includes the parent, it cannot be the child of another one.
      const ids = children.flatMap((item) => child.getEntityIdMap(item) ?? []);
      const parentId: unknown = manager.connection.driver.preparePersistentValue(parent.referencedColumn.getEntityValue(row), parent.referencedColumn);
      const taken =
        ids.length > 0 &&
        (await manager
          .createQueryBuilder<ObjectLiteral>(child.target, 'child')
          .whereInIds(ids)
          .andWhere(`child.${parent.propertyPath} != :parentId`, { parentId })
          .getOne());
      if (taken) throw new Error(`${child.name} ${JSON.stringify(child.getEntityIdMap(taken))} belongs to another ${metadata.name}`);
    }
    for (const item of children) await assertOwnsChildren(manager, child, item);
  }
};
