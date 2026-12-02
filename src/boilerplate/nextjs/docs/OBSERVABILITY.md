# Observability (logs and traces in Grafana)

The server side of the app — route handlers under `src/app/api/`, `src/proxy.ts` and server
rendering — can report to the cluster's Grafana stack:

| Signal | How it leaves the app | Where it lands | Grafana datasource |
|---|---|---|---|
| Traces | OTLP/HTTP from `@vercel/otel` → OpenTelemetry Collector | Tempo | Tempo |
| Logs | One JSON line per entry on stdout/stderr → log shipper on the node | Loki | Loki |

Both carry the same trace id, so a slow or failing request can be followed from the log line to
its trace and on into the backend, and back.

## What gets traced

`src/instrumentation.ts` registers OpenTelemetry once per server instance, on the Node.js
runtime only, and only when `OTEL_EXPORTER_OTLP_ENDPOINT` (or the traces-specific variant) is
set. Locally and in CI nothing is registered and nothing is exported.

Once registered, Next.js emits its own spans for every request and `@vercel/otel` adds one
client span per outgoing `fetch`.

- **Trace context goes to our own backend only.** The W3C `traceparent` header is added to
  `fetch` calls whose origin is `NEXT_PUBLIC_API_BASE_URL` (`src/lib/observability/telemetry-config.ts`).
  Third parties (presigned upload URLs, analytics) never receive it. The URL is also read
  literally in `instrumentation.ts`, so the value Next.js inlined at build time works even when
  the pod's runtime environment does not carry the variable.
- **Health checks are never traced.** `GET /api/healthz` is called every 10–15 s per pod by the
  kubelet; `health-check-sampler.ts` drops it before a span is recorded. The route answers by
  itself and does not call the backend.
- **Query strings never leave the app.** Next.js and the fetch instrumentation put the full
  request target (`?token=…`) in span attributes and in the name of `fetch` spans.
  `redact-span-query.ts` strips them before export. Keep it listed before `'auto'` in
  `spanProcessors`.
- **Errors.** Unhandled server errors go through `onRequestError` in `src/instrumentation.ts`:
  the error is recorded on the active span (the trace turns red) and logged with the route that
  failed.

## Logging

```ts
import { logger } from '@/lib/observability/logger';

const log = logger.child({ component: 'orders' });
log.info('Order loaded', { http: { method, path, status }, durationMs });
log.error('Upstream request failed', { upstream: { service }, err });
```

A line in the cluster looks like:

```json
{"time":"2026-12-02T09:56:05.153Z","level":"info","msg":"Order loaded","service":"my-app","traceId":"a443af3e803d45e1eff445970d1f7ec5","spanId":"f26effbb943f3313","component":"orders","http":{"method":"GET","path":"/api/orders","status":200},"durationMs":5}
```

Rules:

- Server code uses `logger`, never `console.*`.
- The message is a fixed sentence; variable data goes in attributes, so lines can be grouped and
  counted in Loki.
- Errors go in `{ err }`: name, message, stack, `cause` and a Next.js `digest` are kept.
- Keys matching token, cookie, password, secret, captcha, authorization or api-key are replaced
  with `[REDACTED]` at any depth. Log the pathname, never a full URL with its query string.
- `traceId`/`spanId` are only present for sampled requests, so a log line never links to a
  trace that does not exist.
- `LOG_LEVEL` (`debug`/`info`/`warn`/`error`) and `LOG_FORMAT` (`json`/`pretty`) override the
  defaults: `debug` + `pretty` under `next dev`, `info` + `json` everywhere else.

The field names `level` and `traceId` are what the cluster's Loki derived field
(`"traceId":"(\w+)"`) and the Grafana trace-to-logs link read. Do not rename them.

## Following a request

- Add `withTraceIdHeader(response)` from `src/lib/observability/trace-context.ts` to a route
  handler's response to return an `x-trace-id` header. Copy it from the browser's network tab and
  search it in Grafana → Explore → Tempo.
- From a Loki line, use the `traceId` field to open the trace. From a Tempo span, use "Logs for
  this span".

## Configuration

Standard OpenTelemetry variables, set per environment in the deployment values:

| Variable | Example (dev) | Purpose |
|---|---|---|
| `OTEL_EXPORTER_OTLP_ENDPOINT` | `http://otel-collector-opentelemetry-collector.monitoring.svc.cluster.local:4318` | Turns tracing on |
| `OTEL_SERVICE_NAME` | `my-app` | Service name in Tempo and in the log lines. Must equal the app's Loki `app` label |
| `OTEL_RESOURCE_ATTRIBUTES` | `deployment.environment.name=dev,k8s.namespace.name=my-namespace` | Extra resource attributes. `k8s.namespace.name` is what the Grafana trace-to-logs link reads |
| `OTEL_TRACES_SAMPLER_ARG` | `1` | Share of new traces kept (0–1, default 1). Parent-based: a request that arrives with a `traceparent` follows the caller's decision |
| `NEXT_PUBLIC_API_BASE_URL` | `http://my-backend.my-namespace.svc.cluster.local:8080` | Backend origin that receives `traceparent` |
| `LOG_LEVEL` | `info` | Log verbosity |

`OTEL_SDK_DISABLED=true` turns tracing off without removing the endpoint. `OTEL_SERVICE_NAME`
falls back to `nextjs-app` (see `DEFAULT_SERVICE_NAME` in `logger.ts`): set it for every app.

## Not covered

- Browser-side telemetry (Grafana Faro / Real User Monitoring). Client errors still surface only
  as toasts and in the browser console. Sending `traceparent` from the browser straight to the
  gateway would also need the gateway's CORS to allow that header.
- Direct browser → backend calls (Socket.IO, presigned uploads) start their own traces in the
  backend; they are not linked to a Next.js span.
