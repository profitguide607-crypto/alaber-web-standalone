/**
 * R90 / PCM-SEC-01 — boot guard for security environment flags.
 *
 * Contract: a production process refuses to start when a critical security flag
 * is missing or weak. Test/development never refuse — they emit warnings only,
 * so the package and the test suite stay runnable.
 *
 * No flag is written, defaulted silently, or healed here: the guard only decides.
 */
export type Severity = 'critical' | 'warning';

export interface EnvFinding {
  flag: string;
  severity: Severity;
  reason: string;
}

export interface EnvVerdict {
  ok: boolean;
  blocking: EnvFinding[];
  warnings: EnvFinding[];
}

const MIN_SECRET_BYTES = 32;
const MAX_OTP_TTL_SECONDS = 900;
const MAX_OTP_ATTEMPTS = 5;
const SAFE_OTP_ALGOS = ['sha256', 'sha384', 'sha512'];
const MAX_SESSION_TTL_SECONDS = 60 * 60 * 24 * 30;

const present = (value: string | undefined): boolean => Boolean(value && value.trim().length > 0);
const intOr = (value: string | undefined, fallback: number): number => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && Number.isInteger(parsed) ? parsed : fallback;
};

export function inspectSecurityEnv(env: NodeJS.ProcessEnv): EnvVerdict {
  const production = env.NODE_ENV === 'production';
  const blocking: EnvFinding[] = [];
  const warnings: EnvFinding[] = [];
  const flag = (name: string, severity: Severity, reason: string) => {
    const finding: EnvFinding = { flag: name, severity, reason };
    if (severity === 'critical') blocking.push(finding);
    else warnings.push(finding);
  };

  // The signing secret is critical in every environment that issues tokens.
  const secret = env.AUTH_JWT_SECRET;
  if (!present(secret)) flag('AUTH_JWT_SECRET', 'critical', 'missing');
  else if (Buffer.byteLength(secret as string) < MIN_SECRET_BYTES) {
    flag('AUTH_JWT_SECRET', 'critical', `shorter than ${MIN_SECRET_BYTES} bytes`);
  }

  // OTP flags are critical in production, advisory elsewhere.
  const otpSeverity: Severity = production ? 'critical' : 'warning';
  if (!present(env.OTP_PEPPER)) flag('OTP_PEPPER', otpSeverity, 'missing or empty');
  else if ((env.OTP_PEPPER as string).trim().length < 16) {
    flag('OTP_PEPPER', otpSeverity, 'shorter than 16 characters');
  }

  const ttl = intOr(env.OTP_TTL_SECONDS, 300);
  if (ttl <= 0) flag('OTP_TTL_SECONDS', otpSeverity, 'non-positive');
  else if (ttl > MAX_OTP_TTL_SECONDS) flag('OTP_TTL_SECONDS', otpSeverity, `longer than ${MAX_OTP_TTL_SECONDS}s`);

  const attempts = intOr(env.OTP_MAX_ATTEMPTS, 5);
  if (attempts <= 0) flag('OTP_MAX_ATTEMPTS', otpSeverity, 'non-positive');
  else if (attempts > MAX_OTP_ATTEMPTS) flag('OTP_MAX_ATTEMPTS', otpSeverity, `above ${MAX_OTP_ATTEMPTS}`);

  const algo = (env.OTP_HASH_ALGO ?? 'sha256').trim().toLowerCase();
  if (!SAFE_OTP_ALGOS.includes(algo)) flag('OTP_HASH_ALGO', otpSeverity, `unsupported: ${algo}`);

  const sessionTtl = intOr(env.SESSION_TTL_SECONDS, 60 * 60 * 24 * 7);
  if (sessionTtl <= 0) flag('SESSION_TTL_SECONDS', otpSeverity, 'non-positive');
  else if (sessionTtl > MAX_SESSION_TTL_SECONDS) {
    flag('SESSION_TTL_SECONDS', otpSeverity, `above ${MAX_SESSION_TTL_SECONDS}s`);
  }

  if (!present(env.TOKEN_SECRET)) flag('TOKEN_SECRET', production ? 'warning' : 'warning', 'falls back to AUTH_JWT_SECRET');
  if (env.OTP_PEPPER && env.OTP_PEPPER === env.AUTH_JWT_SECRET) {
    flag('OTP_PEPPER', otpSeverity, 'must differ from AUTH_JWT_SECRET');
  }

  return { ok: blocking.length === 0, blocking, warnings };
}

/**
 * Throws in production when any critical finding exists; returns warnings for
 * the caller to log. Never throws outside production.
 */
export function assertSecurityEnv(env: NodeJS.ProcessEnv): EnvVerdict {
  const verdict = inspectSecurityEnv(env);
  if (env.NODE_ENV === 'production' && verdict.blocking.length > 0) {
    const names = [...new Set(verdict.blocking.map((f) => f.flag))].join(',');
    throw new Error(`SECURITY_ENV_UNSAFE:${names}`);
  }
  return verdict;
}
