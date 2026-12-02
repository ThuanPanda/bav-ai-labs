import { SpanStatusCode, trace } from '@opentelemetry/api';
import type { Instrumentation } from 'next';
import { logger } from './logger';

type RequestErrorArgs = Parameters<Instrumentation.onRequestError>;

/**
 * Logs a server error Next.js caught while rendering, in a route handler, a server action or
 * the proxy, and marks the active span as failed so the trace shows it in red.
 *
 * The path is logged without its query string: tokens and search terms can travel there.
 */
export function handleRequestError(error: unknown, request: RequestErrorArgs[1], context: RequestErrorArgs[2]) {
  const span = trace.getActiveSpan();
  if (span && error instanceof Error) {
    span.recordException(error);
    span.setStatus({ code: SpanStatusCode.ERROR, message: error.message });
  }

  logger.error('Unhandled server error', {
    err: error,
    http: { method: request.method, path: request.path.split('?')[0] },
    next: {
      routePath: context.routePath,
      routeType: context.routeType,
      renderSource: context.renderSource,
    },
  });
}
