import { isSpanContextValid, trace, TraceFlags } from '@opentelemetry/api';

/**
 * Server-side structured logger.
 *
 * One JSON object per line on stdout/stderr, which is what the cluster's log shipper reads.
 * Every line carries `traceId`/`spanId` of the active OpenTelemetry span, so Grafana can jump
 * from a log line in Loki to its trace in Tempo and back. Field names match the log
 * pipeline's JSON stage (`level`, `traceId`) and the Loki derived field
 * (`"traceId":"(\w+)"`) — keep them in sync with it.
 *
 * Use it for server code only (route handlers, server actions, Server Components, `proxy.ts`,
 * `instrumentation.ts`). It has no Node-only imports, so it also runs on the Edge runtime.
 * Browser code keeps the existing toast/console handling.
 */

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';
export type LogFormat = 'json' | 'pretty';
export type LogAttributes = Record<string, unknown>;

export type Logger = {
  debug: (msg: string, attributes?: LogAttributes) => void;
  info: (msg: string, attributes?: LogAttributes) => void;
  warn: (msg: string, attributes?: LogAttributes) => void;
  error: (msg: string, attributes?: LogAttributes) => void;
  child: (bindings: LogAttributes) => Logger;
};

type LoggerOptions = {
  service: string;
  level?: LogLevel;
  format?: LogFormat;
  bindings?: LogAttributes;
};

const LEVEL_WEIGHT: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MAX_DEPTH = 6;
const REDACTED = '[REDACTED]';
/** Keys whose values must never reach the log store: tokens, cookies, passwords, captcha. */
const SENSITIVE_KEY = /authorization|cookie|password|secret|token|captcha|api[-_]?key/i;

/** Used when `OTEL_SERVICE_NAME` is not set. Set it per app: it is the service name in Tempo and Loki. */
export const DEFAULT_SERVICE_NAME = 'nextjs-app';

function isLogLevel(value: unknown): value is LogLevel {
  return typeof value === 'string' && value in LEVEL_WEIGHT;
}

function serializeError(error: Error, seen: WeakSet<object>, depth: number): LogAttributes {
  const serialized: LogAttributes = { name: error.name, message: error.message, stack: error.stack };
  const digest = (error as { digest?: unknown }).digest;
  if (digest !== undefined) serialized.digest = digest;
  if (error.cause !== undefined) serialized.cause = sanitize(error.cause, seen, depth + 1);
  return serialized;
}

/** Copies the value into plain JSON: redacts credentials, flattens errors, breaks cycles. */
function sanitize(value: unknown, seen: WeakSet<object>, depth = 0): unknown {
  if (value === null || typeof value !== 'object') {
    return typeof value === 'bigint' ? value.toString() : value;
  }
  if (seen.has(value)) return '[Circular]';
  if (depth >= MAX_DEPTH) return '[Truncated]';
  seen.add(value);
  if (value instanceof Error) return serializeError(value, seen, depth);
  if (Array.isArray(value)) return value.map((item) => sanitize(item, seen, depth + 1));
  const result: LogAttributes = {};
  for (const [key, inner] of Object.entries(value)) {
    result[key] = SENSITIVE_KEY.test(key) ? REDACTED : sanitize(inner, seen, depth + 1);
  }
  return result;
}

function traceFields(): LogAttributes {
  const spanContext = trace.getActiveSpan()?.spanContext();
  // An unsampled request (a health check, or dropped by the ratio) has no trace to link to.
  if (
    !spanContext ||
    !isSpanContextValid(spanContext) ||
    !(spanContext.traceFlags & TraceFlags.SAMPLED)
  )
    return {};
  return { traceId: spanContext.traceId, spanId: spanContext.spanId };
}

function prettyLine(entry: LogAttributes): string {
  const { time, level, msg, ...rest } = entry;
  delete rest.service;
  const clock = String(time).slice(11, 23);
  const extra = Object.keys(rest).length > 0 ? ` ${JSON.stringify(rest)}` : '';
  return `${clock} ${String(level).toUpperCase().padEnd(5)} ${msg}${extra}`;
}

function write(level: LogLevel, line: string) {
  if (level === 'error') console.error(line);
  else if (level === 'warn') console.warn(line);
  else console.log(line);
}

export function createLogger(options: LoggerOptions): Logger {
  const { service, bindings = {} } = options;

  const emit = (level: LogLevel, msg: string, attributes: LogAttributes = {}) => {
    const minimum = options.level ?? resolveLevel();
    if (LEVEL_WEIGHT[level] < LEVEL_WEIGHT[minimum]) return;
    const entry = {
      time: new Date().toISOString(),
      level,
      msg,
      service,
      ...traceFields(),
      ...(sanitize({ ...bindings, ...attributes }, new WeakSet()) as LogAttributes),
    };
    const format = options.format ?? resolveFormat();
    write(level, format === 'pretty' ? prettyLine(entry) : JSON.stringify(entry));
  };

  return {
    debug: (msg, attributes) => emit('debug', msg, attributes),
    info: (msg, attributes) => emit('info', msg, attributes),
    warn: (msg, attributes) => emit('warn', msg, attributes),
    error: (msg, attributes) => emit('error', msg, attributes),
    child: (childBindings) => createLogger({ ...options, bindings: { ...bindings, ...childBindings } }),
  };
}

/** `LOG_LEVEL` wins; otherwise everything in development and `info` and above elsewhere. */
function resolveLevel(): LogLevel {
  const configured = process.env.LOG_LEVEL?.toLowerCase();
  if (isLogLevel(configured)) return configured;
  return process.env.NODE_ENV === 'development' ? 'debug' : 'info';
}

/** JSON in deployed builds (what the log shipper parses); readable lines in `next dev`. */
function resolveFormat(): LogFormat {
  const configured = process.env.LOG_FORMAT?.toLowerCase();
  if (configured === 'json' || configured === 'pretty') return configured;
  return process.env.NODE_ENV === 'development' ? 'pretty' : 'json';
}

export const logger = createLogger({ service: process.env.OTEL_SERVICE_NAME ?? DEFAULT_SERVICE_NAME });
