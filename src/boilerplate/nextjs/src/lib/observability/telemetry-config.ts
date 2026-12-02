import type { Configuration } from '@vercel/otel';
import { HealthCheckSampler, samplingRatio } from './health-check-sampler';
import { DEFAULT_SERVICE_NAME } from './logger';
import { QueryStringRedactor } from './redact-span-query';

type Env = Record<string, string | undefined>;

/** Env vars that hold a backend base URL; only these origins receive the `traceparent` header. */
const BACKEND_URL_VARS = ['NEXT_PUBLIC_API_BASE_URL'] as const;

function toOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * The OpenTelemetry setup for this app, or `null` when tracing is off.
 *
 * Tracing is on only where an OTLP endpoint is configured (the cluster sets
 * `OTEL_EXPORTER_OTLP_ENDPOINT`), so `next dev` and CI never try to export. Every other knob —
 * protocol, extra resource attributes such as `deployment.environment.name` and
 * `k8s.namespace.name` — comes from the standard `OTEL_*` variables, which `@vercel/otel` reads
 * itself. Sampling is parent-based with `OTEL_TRACES_SAMPLER_ARG` as the ratio (default 1), and
 * health-check probes are never traced.
 *
 * Trace context is forwarded to our own backend only. Third parties (presigned upload URLs,
 * analytics, push services) never see our trace ids.
 *
 * `builtInBackendUrls` are the values Next.js inlined at build time: the backend calls use
 * `process.env.NEXT_PUBLIC_API_BASE_URL`, which is fixed in the bundle, so the runtime
 * environment of the pod may not carry that variable at all.
 */
export function buildTelemetryConfig(env: Env, builtInBackendUrls: (string | undefined)[] = []): Configuration | null {
  const endpoint = env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ?? env.OTEL_EXPORTER_OTLP_ENDPOINT;
  if (!endpoint || env.OTEL_SDK_DISABLED === 'true') return null;

  const backendOrigins = [...BACKEND_URL_VARS.map((name) => env[name]), ...builtInBackendUrls]
    .map(toOrigin)
    .filter((origin): origin is string => origin !== null);

  return {
    serviceName: env.OTEL_SERVICE_NAME ?? DEFAULT_SERVICE_NAME,
    attributes: env.NEXT_PUBLIC_VERSION ? { 'service.version': env.NEXT_PUBLIC_VERSION } : {},
    traceSampler: new HealthCheckSampler(samplingRatio(env.OTEL_TRACES_SAMPLER_ARG)),
    // The redactor runs first; 'auto' keeps the default export (OTLP) after it.
    spanProcessors: [new QueryStringRedactor(), 'auto'],
    instrumentationConfig: {
      fetch: { propagateContextUrls: [...new Set(backendOrigins)] },
    },
  };
}
