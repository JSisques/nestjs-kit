import { SpanStatusCode, type Attributes } from '@opentelemetry/api';
import { InMemorySpanExporter, SimpleSpanProcessor, TracerProvider, type SpanLimits } from '@opentelemetry/sdk-trace';
import { describe, expect, it } from 'vitest';

import { PrivateDataRemover } from './index.js';

const exported = (attributes: Attributes, status?: { code: SpanStatusCode; message: string }, spanLimits: SpanLimits = {}) => {
  const exporter = new InMemorySpanExporter();
  // The remover goes last: its place does not matter.
  const provider = new TracerProvider({ spanLimits, spanProcessors: [new SimpleSpanProcessor({ exporter }), new PrivateDataRemover()] });
  const span = provider.getTracer('test').startSpan('span', { attributes });
  if (status) span.setStatus(status);
  span.end();
  return exporter.getFinishedSpans()[0]!;
};

const sql = (text: string, limits?: SpanLimits) => exported({ 'db.query.text': text }, undefined, limits).attributes['db.query.text'];

describe('PrivateDataRemover', () => {
  it.each([
    ['strings', `insert into "note" ("id", "title") values ('01a2', '')`, 'insert into "note" ("id", "title") values (?, ?)'],
    ['quotes in a string', `"title" = 'it''s "mine"' and "a" = '''b'''`, '"title" = ? and "a" = ?'],
    ['backslashes in a string', String.raw`"title" =  E'a\\''s3cret\\' and "a" = 'b'`, '"title" =  ? and "a" = ?'],
    ['a quote after a backslash', String.raw`"title" = e'a\'s3cret' and "a" = 'b'`, '"title" = ? and "a" = ?'],
    ['a string of several lines with a comment', `"title" = 'a\n-- b /* c' and "a" = 'b'`, '"title" = ? and "a" = ?'],
    ['numbers and booleans', '"a" > 12.5 and "b" = -3 and "c" = true and "d" = FALSE limit 20', '"a" > ? and "b" = -? and "c" = ? and "d" = ? limit ?'],
    ['comments', `select 1 /* it's s3cret */ from "a" -- it's\nwhere "b" = 's3cret'`, 'select ? ? from "a" ?\nwhere "b" = ?'],
  ])('should mask the %s of a statement', (_what, text, masked) => {
    expect(sql(text)).toBe(masked);
  });

  it('should keep the names and the parameters of a statement', () => {
    const text = `select n0.id, "n0"."o'x", "a""b", "true1" from note2 n0 where "n0"."id" = $1 and "a" is null`;
    expect(sql(text)).toBe(text);
  });

  it('should mask a value that the limits of the SDK have cut', () => {
    expect(sql(`"a" = 'My s3cret title'`, { attributeValueLengthLimit: 14 })).toBe('"a" = ?');
    expect(sql(String.raw`"a" = E'My\\ s3cret`, { attributeValueLengthLimit: 11 })).toBe('"a" = ?');
  });

  it('should mask a value of many megabytes', () => {
    const large = 'x'.repeat(32_000_000);
    expect(sql(`"a" = '${large}' and "b" = E'${large}\\\\${large}' and "c" = E'${'\\\\'.repeat(4_000_000)}'`)).toBe('"a" = ? and "b" = ? and "c" = ?');
  });

  it('should remove the query string of the URLs, and keep the rest of the span', () => {
    const { attributes } = exported({
      'url.path': '/notes',
      'url.query': 'title=s3cret',
      'url.full': 'https://api.test/notes?title=s3cret#s3cret',
      'http.route': '/notes',
    });
    expect(attributes).toStrictEqual({ 'url.path': '/notes', 'url.full': 'https://api.test/notes', 'http.route': '/notes' });
  });

  it('should keep a failed span as an error without its message', () => {
    const { status } = exported({}, { code: SpanStatusCode.ERROR, message: 'invalid input syntax for type uuid: "s3cret"' });
    expect(status).toStrictEqual({ code: SpanStatusCode.ERROR });
  });
});
