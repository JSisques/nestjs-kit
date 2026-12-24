/** The token of an `Authorization: Bearer <token>` header. */
export const bearerToken = (authorization: string | undefined): string | undefined => authorization?.match(/^Bearer +(\S+)$/i)?.[1];

/** The `WWW-Authenticate` of the 401 to a request with that `Authorization` header. */
export const bearerChallenge = (authorization: string | undefined): string =>
  authorization === undefined ? 'Bearer' : 'Bearer error="invalid_token"';
