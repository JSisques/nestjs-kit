import type { InjectionToken } from '@nestjs/common';

export const OPTIONS = Symbol('AUTH_OPTIONS');

export interface ICredentialOptions {
  /** Injection token of the `IAuthenticator` that checks it. Any module of the application can provide it. */
  readonly authenticator: InjectionToken;
  /** The cookie that carries it, never read in gRPC. Without it, the credential is the token of `Authorization: Bearer`. */
  readonly cookie?: string;
}

export interface IAuthOptions {
  /**
   * The credentials that the application accepts, by the name that `currentPrincipal()` tells.
   * When a request carries several, the first one here decides.
   */
  readonly credentials: Readonly<Record<string, ICredentialOptions>>;
}
