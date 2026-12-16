import type { FastifyInstance, FastifyReply } from 'fastify';

/**
 * Baseline headers applied to every response.
 * Rationale for each value is kept next to the header so a future change
 * that weakens it has to argue against a written reason.
 */
const BASELINE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy': [
    'accelerometer=()',
    'camera=()',
    'geolocation=()',
    'microphone=()',
    'payment=()',
    'usb=()',
  ].join(', '),
} as const;

/**
 * HSTS is only meaningful over TLS. Sending it from a plain-HTTP development
 * listener would poison the browser for localhost for the max-age window, so it
 * is emitted only when the process is configured for production.
 */
const HSTS_VALUE = 'max-age=31536000; includeSubDomains';

/**
 * The API returns JSON only. It never loads a document, a script, a font or an
 * image, so the policy is the strictest possible one that still allows the
 * responses to be read by the clients we allow through CORS.
 */
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export interface SecurityHeaderOptions {
  /** Emit HSTS. Defaults to NODE_ENV === 'production'. */
  readonly hsts?: boolean;
  /** Report the policy instead of enforcing it (first rollout week). */
  readonly reportOnly?: boolean;
  /** Override the CSP, used by the Flutter Web shell that needs its own policy. */
  readonly contentSecurityPolicy?: string;
}

export function contentSecurityPolicyFor(options: SecurityHeaderOptions = {}): string {
  return options.contentSecurityPolicy ?? API_CSP;
}

export function buildSecurityHeaders(
  options: SecurityHeaderOptions = {},
): Record<string, string> {
  const hsts = options.hsts ?? process.env.NODE_ENV === 'production';
  const headers: Record<string, string> = { ...BASELINE_HEADERS };
  if (hsts) headers['Strict-Transport-Security'] = HSTS_VALUE;
  const cspName = options.reportOnly
    ? 'Content-Security-Policy-Report-Only'
    : 'Content-Security-Policy';
  headers[cspName] = contentSecurityPolicyFor(options);
  return headers;
}

/**
 * Flutter Web shell policy. `wasm-unsafe-eval` is required by the SQLite WASM
 * build shipped in app/web/sqlite3.wasm; without it the local database cannot
 * start. It is the one exemption in the whole policy and it is documented here.
 */
export const FLUTTER_WEB_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

export function installJsonApiSecurityHeaders(
  fastify: FastifyInstance,
  options: SecurityHeaderOptions = {},
): void {
  const headers = buildSecurityHeaders(options);
  fastify.addHook('onSend', async (_request, reply: FastifyReply, payload) => {
    for (const [name, value] of Object.entries(headers)) reply.header(name, value);
    return payload;
  });
}
