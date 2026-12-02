import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';

/**
 * Span attributes that carry a URL or path. Next.js and the fetch instrumentation fill them with
 * the full request target, query string included — and tokens (reset, invite, magic link) and
 * search terms travel in query strings.
 */
const URL_ATTRIBUTES = ['http.target', 'http.url', 'url.full', 'url.path'];
const QUERY_ATTRIBUTES = ['url.query'];

function stripQuery(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const queryStart = value.indexOf('?');
  return queryStart === -1 ? value : value.slice(0, queryStart);
}

/**
 * Removes query strings from spans before they are exported, so nothing sensitive reaches Tempo
 * even when the collector does not scrub it. List it before `'auto'` in `spanProcessors`
 * (see telemetry-config.ts): processors run in order and `'auto'` is the one that exports.
 *
 * The sampler still sees the original `http.target` when a span starts, so health-check
 * detection is unaffected.
 */
export class QueryStringRedactor implements SpanProcessor {
  onStart(span: Span): void {
    // Span names are fixed when the span starts (e.g. `fetch GET <url>`).
    const named = span as unknown as ReadableSpan;
    const name = stripQuery(named.name);
    if (typeof name === 'string' && name !== named.name) span.updateName(name);
  }

  onEnd(span: ReadableSpan): void {
    const attributes = span.attributes as Record<string, unknown>;
    for (const key of URL_ATTRIBUTES) {
      if (key in attributes) attributes[key] = stripQuery(attributes[key]);
    }
    for (const key of QUERY_ATTRIBUTES) delete attributes[key];
  }

  forceFlush(): Promise<void> {
    return Promise.resolve();
  }

  shutdown(): Promise<void> {
    return Promise.resolve();
  }
}
