import { NextResponse } from 'next/server';

/**
 * Liveness/readiness probe for the cluster. It answers by itself — it must not depend on the
 * backend — and the tracing sampler never records it (see src/lib/observability/health-check-sampler.ts).
 * `src/proxy.ts` leaves `/api/*` alone, so no login redirect applies.
 */
export function GET() {
  return NextResponse.json({ status: 'ok' });
}
