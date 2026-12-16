import { createHash, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * WhatsApp registration and OTP policy.
 *
 * Pure functions so the policy can be tested without a network or a database.
 * The code that actually sends the message lives in the connector; this module
 * decides *whether* a registration may proceed.
 */

export const OTP_LENGTH = 6;
export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_MAX_SENDS_PER_HOUR = 5;

export type CustomerKind = 'cash' | 'credit';

export type RegistrationStatus =
  | 'pending_otp'
  | 'otp_verified'
  | 'pending_documents'
  | 'pending_review'
  | 'approved'
  | 'rejected';

export class RegistrationError extends Error {
  constructor(
    readonly code:
      | 'invalid_phone'
      | 'missing_trade_name'
      | 'missing_cr_document'
      | 'missing_cr_number'
      | 'cooldown'
      | 'send_limit'
      | 'expired'
      | 'bad_code'
      | 'too_many_attempts'
      | 'already_consumed'
      | 'illegal_transition',
    message: string,
  ) {
    super(message);
    this.name = 'RegistrationError';
  }
}

/**
 * Normalises a phone number to E.164. Accepts local Gulf formats by supplying
 * the country code, because typing `05xxxxxxxx` is what a customer actually does.
 */
export function toE164(raw: string, defaultCountryCode = '966'): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (digits.length === 0) throw new RegistrationError('invalid_phone', 'phone is empty');
  let value = digits;
  if (value.startsWith('+')) value = value.slice(1);
  if (value.startsWith('00')) value = value.slice(2);
  if (value.startsWith('0')) value = defaultCountryCode + value.slice(1);
  if (!value.startsWith(defaultCountryCode) && value.length <= 10) {
    value = defaultCountryCode + value;
  }
  if (!/^\d{8,15}$/.test(value)) {
    throw new RegistrationError('invalid_phone', `cannot normalise "${raw}" to E.164`);
  }
  return `+${value}`;
}

export function generateOtp(randomIntFn: (min: number, max: number) => number = randomInt): string {
  const ceiling = 10 ** OTP_LENGTH;
  return String(randomIntFn(0, ceiling)).padStart(OTP_LENGTH, '0');
}

/** The code is never stored; only this digest is, and it is bound to the phone. */
export function hashOtp(code: string, phoneE164: string, pepper: string): string {
  return createHash('sha256').update(`${pepper}:${phoneE164}:${code}`).digest('hex');
}

export function verifyOtp(
  code: string,
  phoneE164: string,
  pepper: string,
  storedHash: string,
): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const candidate = Buffer.from(hashOtp(code, phoneE164, pepper), 'hex');
  let stored: Buffer;
  try {
    stored = Buffer.from(storedHash, 'hex');
  } catch {
    return false;
  }
  if (candidate.length !== stored.length) return false;
  return timingSafeEqual(candidate, stored);
}

export interface OtpState {
  attempts: number;
  expiresAtMs: number | null;
  consumedAtMs: number | null;
  lastSentAtMs: number | null;
  sendCount: number;
}

export function assertCanSend(state: OtpState, now: number): void {
  if (state.consumedAtMs != null) {
    throw new RegistrationError('already_consumed', 'this registration is already verified');
  }
  if (state.lastSentAtMs != null && now - state.lastSentAtMs < OTP_RESEND_COOLDOWN_MS) {
    const wait = Math.ceil((OTP_RESEND_COOLDOWN_MS - (now - state.lastSentAtMs)) / 1000);
    throw new RegistrationError('cooldown', `انتظر ${wait} ثانية قبل إعادة الإرسال`);
  }
  if (state.sendCount >= OTP_MAX_SENDS_PER_HOUR) {
    throw new RegistrationError('send_limit', 'تم تجاوز عدد الرسائل المسموح خلال ساعة');
  }
}

export function assertCanAttempt(state: OtpState, now: number): void {
  if (state.consumedAtMs != null) {
    throw new RegistrationError('already_consumed', 'this registration is already verified');
  }
  if (state.expiresAtMs == null || now > state.expiresAtMs) {
    throw new RegistrationError('expired', 'انتهت صلاحية رمز التحقق، اطلب رمزاً جديداً');
  }
  if (state.attempts >= OTP_MAX_ATTEMPTS) {
    throw new RegistrationError('too_many_attempts', 'تم تجاوز عدد المحاولات المسموح');
  }
}

/**
 * Documents a credit customer must supply before review.
 *
 * A credit account is a promise to pay later, so the paperwork is the product,
 * not an obstacle: without a trade name and a commercial registration the
 * business cannot be invoiced or pursued.
 */
export function assertCreditDocuments(input: {
  kind: CustomerKind;
  tradeName?: string | null;
  commercialRegistrationNo?: string | null;
  crDocumentKey?: string | null;
}): void {
  if (input.kind !== 'credit') return;
  if (!input.tradeName || input.tradeName.trim().length < 2) {
    throw new RegistrationError('missing_trade_name', 'الاسم التجاري مطلوب لحساب الآجل');
  }
  if (!input.commercialRegistrationNo || !/^[\dA-Za-z-]{4,40}$/.test(input.commercialRegistrationNo.trim())) {
    throw new RegistrationError('missing_cr_number', 'رقم السجل التجاري مطلوب وصحيح');
  }
  if (!input.crDocumentKey || input.crDocumentKey.trim().length === 0) {
    throw new RegistrationError('missing_cr_document', 'صورة السجل التجاري مطلوبة لحساب الآجل');
  }
}

/** The only legal moves. Everything else is rejected, including going backwards. */
const TRANSITIONS: Record<RegistrationStatus, RegistrationStatus[]> = {
  pending_otp: ['otp_verified', 'rejected'],
  otp_verified: ['pending_documents', 'pending_review', 'approved', 'rejected'],
  pending_documents: ['pending_review', 'rejected'],
  pending_review: ['approved', 'rejected'],
  approved: [],
  rejected: [],
};

export function nextStatus(
  from: RegistrationStatus,
  to: RegistrationStatus,
  context: { kind: CustomerKind; documentsComplete: boolean },
): RegistrationStatus {
  if (!TRANSITIONS[from].includes(to)) {
    throw new RegistrationError('illegal_transition', `${from} cannot become ${to}`);
  }
  if (from === 'otp_verified' && to === 'approved' && context.kind === 'credit') {
    throw new RegistrationError(
      'illegal_transition',
      'a credit account needs document review before approval',
    );
  }
  if (to === 'pending_review' && context.kind === 'credit' && !context.documentsComplete) {
    throw new RegistrationError('missing_cr_document', 'documents are incomplete');
  }
  return to;
}

/** Tier thresholds in minor units of lifetime spend. */
export function tierForSpend(lifetimeSpendMinor: number): 'basic' | 'silver' | 'gold' | 'platinum' {
  if (lifetimeSpendMinor >= 5_000_000) return 'platinum';
  if (lifetimeSpendMinor >= 1_500_000) return 'gold';
  if (lifetimeSpendMinor >= 300_000) return 'silver';
  return 'basic';
}

export function pointsForOrder(totalMinor: number): number {
  if (totalMinor <= 0) return 0;
  return Math.floor(totalMinor / 1000);
}
