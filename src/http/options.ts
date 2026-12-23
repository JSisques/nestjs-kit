export interface IHttpErrorsOptions {
  /** HTTP status of each exception code. A code with no status answers 500. */
  statuses?: Readonly<Record<string, number>>;
  /** Builds the `type` URI from the code. Without it, `type` is `about:blank`. */
  typeFor?: (code: string) => string;
}

export const OPTIONS = Symbol('HTTP_ERRORS_OPTIONS');
