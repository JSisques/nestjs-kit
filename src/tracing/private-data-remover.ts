import { SpanStatusCode, type Attributes, type SpanStatus } from '@opentelemetry/api';

/** What the remover uses of the span of the SDK, so the kit does not need its package. */
interface IEndingSpan {
  readonly attributes: Attributes;
  readonly status: SpanStatus;
  setStatus(status: SpanStatus): unknown;
}

/**
 * The parts of a statement, in the order in which they are tried: a name in quotes or a parameter, which stay, and the
 * start of a string, a comment, a number or a boolean, which do not.
 */
const STATEMENT_PARTS = /("[^"]*"|\$\d+)|((?:\be)?')|\/\*[^]*?(?:\*\/|$)|--.*|\b(?:\d[\w.]*|true|false)\b/gi;

/** In a loop: one expression for the whole string overflows the stack with a value of many megabytes. */
const endOfString = (statement: string, start: number, hasEscapes: boolean): number => {
  const stops = hasEscapes ? /\\[^]?|''|'/g : /''|'/g;
  stops.lastIndex = start;
  for (let stop = stops.exec(statement); stop; stop = stops.exec(statement)) if (stop[0] === "'") return stops.lastIndex;
  // The limits of the SDK can cut a statement in the middle of a value.
  return statement.length;
};

const maskValues = (statement: string): string => {
  const parts = new RegExp(STATEMENT_PARTS);
  let masked = '';
  let start = 0;
  for (let part = parts.exec(statement); part; part = parts.exec(statement)) {
    const [, kept, quote] = part;
    if (kept) continue;
    if (quote) parts.lastIndex = endOfString(statement, parts.lastIndex, quote.length > 1);
    masked += `${statement.slice(start, part.index)}?`;
    start = parts.lastIndex;
  }
  return masked + statement.slice(start);
};

/**
 * Removes the private data that the public instrumentations write in the spans: the values in the text of the SQL,
 * where MikroORM puts them, the query strings, and the message of an error, where PostgreSQL can quote a value.
 *
 * Add it to the `spanProcessors` of the SDK, in any place. It changes the spans of the whole process.
 */
export class PrivateDataRemover {
  /** Runs before the `onEnd` of every processor, so none exports the span as it was. */
  onEnding(span: IEndingSpan): void {
    const { attributes, status } = span;
    const statement = attributes['db.query.text'];
    if (typeof statement === 'string') attributes['db.query.text'] = maskValues(statement);
    delete attributes['url.query'];
    const url = attributes['url.full'];
    if (typeof url === 'string') attributes['url.full'] = url.replace(/[?#].*/, '');
    if (status.code === SpanStatusCode.ERROR) span.setStatus({ code: status.code });
  }

  onStart(): void {}

  onEnd(): void {}

  async forceFlush(): Promise<void> {}

  async shutdown(): Promise<void> {}
}
