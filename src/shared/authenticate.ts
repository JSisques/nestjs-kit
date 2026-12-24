import { UnauthenticatedException, type IAuthenticator, type IPrincipal } from '@jsisques/ddd-kit/transport';

/** The principal of `token`. Rejects with `UnauthenticatedException` when there is none. */
export async function authenticate(authenticator: IAuthenticator | undefined, token: string | undefined): Promise<IPrincipal> {
  if (!authenticator || token === undefined) throw new UnauthenticatedException();
  const principal = (await authenticator.authenticate(token)) as Partial<IPrincipal> | null | undefined;
  // Breaks the contract, but it must not run as anonymous.
  if (!principal?.userId) throw new UnauthenticatedException();
  // The buses turn a missing tenant into null, and currentPrincipal() compares both.
  return { userId: principal.userId, tenantId: principal.tenantId ?? null };
}
