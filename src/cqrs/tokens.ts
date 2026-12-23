/** Injection token of the `ICommandBus` of ddd-kit. */
export const COMMAND_BUS = Symbol('COMMAND_BUS');

/** Injection token of the `IQueryBus` of ddd-kit. */
export const QUERY_BUS = Symbol('QUERY_BUS');

/** Injection token of the `IEventBus` of ddd-kit. */
export const EVENT_BUS = Symbol('EVENT_BUS');

/** Injection token of the `IMetrics` of ddd-kit, which the application provides. */
export const METRICS = Symbol('METRICS');
