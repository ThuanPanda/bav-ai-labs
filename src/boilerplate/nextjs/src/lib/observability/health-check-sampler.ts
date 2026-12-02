import type { Attributes, Context, Link, SpanKind } from '@opentelemetry/api';
import {
  ParentBasedSampler,
  SamplingDecision,
  TraceIdRatioBasedSampler,
  type Sampler,
  type SamplingResult,
} from '@opentelemetry/sdk-trace-base';

/**
 * Paths the kubelet probes every 10–15 s per pod. Tracing them would bury real requests in
 * Tempo under thousands of identical traces.
 */
const HEALTH_CHECK_PATHS = ['/api/healthz'];

function isHealthCheck(target: unknown) {
  if (typeof target !== 'string') return false;
  const path = target.split('?')[0];
  return HEALTH_CHECK_PATHS.includes(path);
}

/**
 * Drops health-check requests, then samples everything else the standard way: follow the
 * caller's decision when a `traceparent` came in, otherwise keep `ratio` of new traces.
 *
 * Next.js sets `http.target` when it starts the request span, which is what makes the
 * decision possible here; dropping the request span drops all of its child spans too.
 */
export class HealthCheckSampler implements Sampler {
  private readonly delegate: Sampler;

  constructor(ratio: number) {
    this.delegate = new ParentBasedSampler({ root: new TraceIdRatioBasedSampler(ratio) });
  }

  shouldSample(
    context: Context,
    traceId: string,
    spanName: string,
    spanKind: SpanKind,
    attributes: Attributes,
    links: Link[],
  ): SamplingResult {
    if (isHealthCheck(attributes['http.target'])) return { decision: SamplingDecision.NOT_RECORD };
    return this.delegate.shouldSample(context, traceId, spanName, spanKind, attributes, links);
  }

  toString() {
    return `HealthCheckSampler{${this.delegate.toString()}}`;
  }
}

/** `OTEL_TRACES_SAMPLER_ARG` as a ratio in [0, 1]; anything else means "keep everything". */
export function samplingRatio(value: string | undefined): number {
  const ratio = Number(value);
  return value !== undefined && value !== '' && Number.isFinite(ratio) && ratio >= 0 && ratio <= 1 ? ratio : 1;
}
