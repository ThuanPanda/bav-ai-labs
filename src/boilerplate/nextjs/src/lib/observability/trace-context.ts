import { isSpanContextValid, SpanStatusCode, trace, TraceFlags, type Attributes } from '@opentelemetry/api';

/** Response header carrying the trace id, so a failure seen in the browser can be found in Tempo. */
export const TRACE_ID_HEADER = 'x-trace-id';

/**
 * Trace id of the active span, or `null` when tracing is off or this request was not sampled
 * (a health check, or dropped by the sampling ratio) — such an id would point at nothing.
 */
export function currentTraceId(): string | null {
  const spanContext = trace.getActiveSpan()?.spanContext();
  if (!spanContext || !isSpanContextValid(spanContext)) return null;
  return spanContext.traceFlags & TraceFlags.SAMPLED ? spanContext.traceId : null;
}

/** Adds attributes to the active span (the request span of a route handler). */
export function annotateActiveSpan(attributes: Attributes) {
  trace.getActiveSpan()?.setAttributes(attributes);
}

/** Records the error on the active span and marks the span as failed. */
export function recordActiveSpanError(error: unknown) {
  const span = trace.getActiveSpan();
  if (!span) return;
  if (error instanceof Error) span.recordException(error);
  span.setStatus({ code: SpanStatusCode.ERROR, message: error instanceof Error ? error.message : String(error) });
}

/** Adds `x-trace-id` to a response when the request is being traced. */
export function withTraceIdHeader<T extends { headers: Headers }>(response: T): T {
  const traceId = currentTraceId();
  if (traceId) response.headers.set(TRACE_ID_HEADER, traceId);
  return response;
}
