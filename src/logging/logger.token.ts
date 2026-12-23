/** Injection token of the `ILogger` of ddd-kit. Apart from the module, so that importing it does not load pino. */
export const LOGGER = Symbol('LOGGER');
