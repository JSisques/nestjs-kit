import { UnderscoreNamingStrategy } from '@mikro-orm/core';

/** Takes the table from the name of the entity, without its `Entity` suffix: `OrderLineEntity` gives `order_line`. */
export class EntityNamingStrategy extends UnderscoreNamingStrategy {
  /** A written `tableName` wins, as the entities of the kit have. */
  override classToTableName(entityName: string, tableName?: string): string {
    return tableName ?? super.classToTableName(entityName.replace(/Entity$/, ''));
  }
}
