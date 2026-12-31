import { defineEntity, MikroORM, p } from '@mikro-orm/postgresql';
import { expect, it } from 'vitest';

import { EntityNamingStrategy, OutboxMessageEntity } from './index.js';

const properties = { id: p.uuid().primary() };

it.each([
  ['take the table from the name of the entity, without its suffix', defineEntity({ name: 'OrderLineEntity', properties }), 'order_line'],
  ['take it whole from a name without the suffix', defineEntity({ name: 'OrderLine', properties }), 'order_line'],
  ['remove only the suffix', defineEntity({ name: 'EntityTagEntity', properties }), 'entity_tag'],
  ['keep a written table name', defineEntity({ name: 'NoteEntity', tableName: 'all_notes', properties }), 'all_notes'],
  ['keep the table of the entities of the kit', OutboxMessageEntity, 'outbox_messages'],
])('should %s', (_name, entity, table) => {
  const orm = new MikroORM({ clientUrl: 'postgres://localhost/unused', namingStrategy: EntityNamingStrategy, entities: [entity] });

  expect(orm.getMetadata().getByClassName(entity.meta.className).tableName).toBe(table);
});

it('should also remove the suffix from the names of a many-to-many relation', () => {
  const Tag = defineEntity({ name: 'TagEntity', properties });
  const Order = defineEntity({ name: 'OrderEntity', properties: { ...properties, tags: () => p.manyToMany(Tag) } });
  const orm = new MikroORM({ clientUrl: 'postgres://localhost/unused', namingStrategy: EntityNamingStrategy, entities: [Order, Tag] });

  expect(orm.getMetadata().getByClassName('OrderEntity').properties.tags).toMatchObject({
    pivotTable: 'order_tags',
    joinColumns: ['order_id'],
    inverseJoinColumns: ['tag_id'],
  });
});
