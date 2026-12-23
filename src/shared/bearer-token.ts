/** The token of an `Authorization: Bearer <token>` header. */
export const bearerToken = (authorization: string | undefined): string | undefined => authorization?.match(/^Bearer +(\S+)$/i)?.[1];
