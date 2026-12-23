/** Injection token of the `IUnitOfWork` of ddd-kit, which is a `MikroOrmUnitOfWork`. */
export const UNIT_OF_WORK = Symbol('UNIT_OF_WORK');

/** Token of the middleware that runs each command in the unit of work, for `commandMiddlewares` of `CqrsModule`. */
export const UNIT_OF_WORK_MIDDLEWARE = Symbol('UNIT_OF_WORK_MIDDLEWARE');

/** Token of the middleware that gives each message its own `EntityManager`, for queries and events. */
export const ENTITY_MANAGER_MIDDLEWARE = Symbol('ENTITY_MANAGER_MIDDLEWARE');
