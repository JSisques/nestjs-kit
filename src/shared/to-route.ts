/** As in a controller, the leading slash is optional. The adapters need it: without it, Express never matches. */
export const toRoute = (path: string): string => (path.startsWith('/') ? path : `/${path}`);
