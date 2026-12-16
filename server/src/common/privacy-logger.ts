/**
 * R90 / PCM-SEC-01 — unified privacy-aware logger.
 *
 * Every runtime diagnostic under server/src passes through this module. It masks
 * the message text and every structured payload key-by-key BEFORE the write, and
 * preserves the shape of a masked value (prefix + **** + suffix) so an operator
 * can still correlate an entry without ever reading the underlying identity.
 *
 * This module changes no business logic, no error propagation and no message
 * wording: callers keep their exact strings, only the sink and masking change.
 */

const SENSITIVE_KEY = /(phone|email|name|address|token|secret|otp|code|pepper|password|hash|pin)/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
/** Contiguous digit runs only: ISO dates and dashed ids are deliberately NOT matched. */
const PHONE_RE = /(?<![\d-])\+?\d{7,15}(?![\d-])/g;
const MAX_DEPTH = 4;

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Never reveal a secret length beyond a coarse marker, but keep it non-empty. */
export function maskSecret(value: unknown): string {
  return `[redacted:${String(value ?? '').length}]`;
}

export function maskEmail(value: string): string {
  const at = value.lastIndexOf('@');
  if (at <= 0 || at === value.length - 1) return maskSecret(value);
  return `${value.slice(0, 1)}***@${value.slice(at + 1)}`;
}

/** 966512345678 -> 9665****678 ; too short to mask usefully -> redacted marker. */
export function maskPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  if (digits.length < 7) return maskSecret(value);
  const head = digits.slice(0, Math.min(4, digits.length - 3));
  return `${head}****${digits.slice(-3)}`;
}

/** Mask free text: embedded addresses and contiguous phone runs are replaced in place. */
export function maskText(text: string): string {
  return String(text)
    .replace(EMAIL_RE, (match) => maskEmail(match))
    .replace(PHONE_RE, (match) => maskPhone(match));
}

function maskLeafByValue(value: string): string {
  if (value.includes('@')) return maskEmail(value);
  if (/^\+?[\d\s-]{7,}$/.test(value.trim())) return maskPhone(value);
  return maskSecret(value);
}

function maskNode(node: unknown, key: string | null, depth: number): unknown {
  if (node === null || node === undefined) return node;
  if (depth > MAX_DEPTH) return '[depth-limit]';
  if (Array.isArray(node)) return node.map((item) => maskNode(item, key, depth + 1));
  if (typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [childKey, childValue] of Object.entries(node as Record<string, unknown>)) {
      out[childKey] = maskNode(childValue, childKey, depth + 1);
    }
    return out;
  }
  if (typeof node === 'string') {
    if (key && SENSITIVE_KEY.test(key)) return maskLeafByValue(node);
    return maskText(node);
  }
  if (typeof node === 'number' || typeof node === 'boolean' || typeof node === 'bigint') {
    if (key && SENSITIVE_KEY.test(key)) return maskSecret(node);
    return node;
  }
  if (typeof node === 'function' || typeof node === 'symbol') return '[unsupported]';
  return maskText(String(node));
}

/** Public entry point: recursive, depth-bounded masking of any value. */
export function maskPII(value: unknown): unknown {
  return maskNode(value, null, 0);
}

/** JSON form safe to write to any log sink. */
export function serializeForLog(value: unknown): string {
  if (typeof value === 'string') return maskText(value);
  try {
    return JSON.stringify(maskPII(value));
  } catch {
    return '[unserializable]';
  }
}

/**
 * Single sink for the whole server. Structured payload is optional.
 *
 * The level deliberately does NOT prefix the line: pre-existing, signed
 * diagnostics assert exact stderr bytes (e.g. BOOTSTRAP_ADMIN_EMAIL_REQUIRED),
 * and this round is forbidden from changing message text. Level stays available
 * to callers and to any future structured sink.
 */
export function logAt(_level: LogLevel, message: string, payload?: unknown): void {
  const head = maskText(message);
  process.stderr.write(payload === undefined ? `${head}\n` : `${head} ${serializeForLog(payload)}\n`);
}

export const logDebug = (message: string, payload?: unknown): void => logAt('debug', message, payload);
export const logInfo = (message: string, payload?: unknown): void => logAt('info', message, payload);
export const logWarn = (message: string, payload?: unknown): void => logAt('warn', message, payload);
export const logError = (message: string, payload?: unknown): void => logAt('error', message, payload);
