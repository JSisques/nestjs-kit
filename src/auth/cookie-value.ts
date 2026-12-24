/** The value of the first cookie called `name` in a `Cookie` header. */
export function cookieValue(header: string | undefined, name: string): string | undefined {
  const pair = header
    ?.split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name}=`));
  if (pair === undefined) return undefined;

  const value = pair.slice(name.length + 1);
  try {
    // Express and Fastify encode the cookies that they write.
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
