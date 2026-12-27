import { SpanStatusCode, type Attributes, type SpanStatus } from '@opentelemetry/api';

/** What the remover uses of the span of the SDK, so the kit does not need its package. */
interface IEndingSpan {
  readonly attributes: Attributes;
  readonly status: SpanStatus;
  setStatus(status: SpanStatus): unknown;
}

/**
 * The parts of a statement, in the order in which they are tried: a name in quotes or a parameter, which stay, and a
 * string with backslashes, another string, a comment, a number or a boolean, which do not. The limits of the SDK can
 * cut a statement, so a string or a comment can also finish with it.
 */
const STATEMENT_PARTS =
  /("(?:[^"]|"")*"|\$\d+)|\be'(?:[^'\\]|\\[^]?|'')*(?:'|$)|(?:'[^']*(?:'|$))+|\/\*[^]*?(?:\*\/|$)|--.*|\b(?:\d[\w.]*|true|false)\b/gi;

const maskValues = (statement: string): string => statement.replace(STATEMENT_PARTS, (_part, kept?: string) => kept ?? '?');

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
