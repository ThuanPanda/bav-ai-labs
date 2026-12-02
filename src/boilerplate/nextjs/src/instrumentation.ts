import type { Instrumentation } from 'next';

/**
 * Next.js calls this once per server instance, before any request is handled.
 *
 * Tracing runs on the Node.js runtime only and only where an OTLP endpoint is configured —
 * see src/lib/observability/telemetry-config.ts and docs/OBSERVABILITY.md.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;

  const { buildTelemetryConfig } = await import('./lib/observability/telemetry-config');
  // Read literally so Next.js inlines the build-time backend URL (see telemetry-config.ts).
  const config = buildTelemetryConfig(process.env, [process.env.NEXT_PUBLIC_API_BASE_URL]);
  if (!config) return;

  const { registerOTel } = await import('@vercel/otel');
  registerOTel(config);
}

export const onRequestError: Instrumentation.onRequestError = async (error, request, context) => {
  const { handleRequestError } = await import('./lib/observability/request-error');
  handleRequestError(error, request, context);
};
