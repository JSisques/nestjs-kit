export { currentPrincipal } from '../context/request-message.js';
export type { ICurrentPrincipal } from '../context/request-message.js';
export { AUTHORIZER } from '../shared/permissions.js';
export { Public } from '../shared/public.decorator.js';
export { AuthModule } from './auth.module.js';
export { CurrentPrincipal, RequirePermissions } from './decorators.js';
export type { IAuthOptions, ICredentialOptions } from './options.js';
