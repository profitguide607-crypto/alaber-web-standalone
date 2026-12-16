import { BadRequestException, ConflictException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';

/** Identifier formatting only: NEVER proof of phone ownership or a merge key.
 * Do not infer a country or rewrite existing rows. Legacy national phones remain
 * national; international 00 and + prefixes are equivalent for new input.
 */
export function normalizeRegistrationPhone(value: string): string {
  if (typeof value !== 'string' || value.length > 32 || /[\u0000-\u001f\u007f]/.test(value) || !/^\+?[0-9 ()-]+$/.test(value.trim())) {
    throw new BadRequestException('registration_phone_invalid');
  }
  let phone = value.trim().replace(/[ ()-]/g, '');
  if (phone.startsWith('00')) phone = '+' + phone.slice(2);
  if (!/^\+?[0-9]{7,15}$/.test(phone) || (phone.startsWith('+') && phone[1] === '0')) {
    throw new BadRequestException('registration_phone_invalid');
  }
  return phone;
}

export function registrationContact(input: {email?: string; phone?: string}) {
  const email = input.email?.trim() ?? '';
  const phone = input.phone == null || (typeof input.phone === 'string' && input.phone.trim() === '') ? null : normalizeRegistrationPhone(input.phone);
  if (!email && !phone) throw new BadRequestException('registration_contact_required');
  return {email, phone};
}

// Compare old phone formatting without changing any stored identifier. Empty
// contact emails must never collide with every other phone-only account.
const digitsSql = (column: string) => `replace(replace(replace(replace(${column},' ',''),'(',''),')',''),'-','')`;
const phoneSql = (column: string) => `(CASE WHEN substr(${digitsSql(column)},1,2)='00'
  THEN '+' || substr(${digitsSql(column)},3) ELSE ${digitsSql(column)} END)`;

/// Login identifiers stay unique. Contact channels deliberately do not. A new
/// account never inherits roles, password, addresses or balances of a contact match.
export function registerContact(db:DatabaseSync,id:string,input:{email:string;phone:string|null;
  displayName:string;allowDuplicateContact?:boolean},passwordHash:string) {
  const duplicate=!!db.prepare(`SELECT 1 FROM users WHERE (?<>'' AND email=? COLLATE NOCASE) OR (? IS NOT NULL AND ${phoneSql('phone')}=?)
    UNION ALL SELECT 1 FROM account_contacts WHERE (?<>'' AND email=? COLLATE NOCASE) OR (? IS NOT NULL AND ${phoneSql('phone')}=?) LIMIT 1`)
    .get(input.email,input.email,input.phone,input.phone,input.email,input.email,input.phone,input.phone);
  if(duplicate&&!input.allowDuplicateContact) throw new ConflictException({
    code:'duplicate_contact_confirmation_required',
    message:'هذا الرقم أو البريد مسجل مسبقاً — هل تريد تسجيل حساب ثانٍ بنفس الرقم أو البريد؟',
  });
  const loginIdentifier=(duplicate || !input.email)?`account-${id}@login.alaber.invalid`:input.email;
  db.prepare("INSERT INTO users(id,email,phone,password_hash,display_name,status) VALUES(?,?,?,?,?,'active')")
    .run(id,loginIdentifier,duplicate?null:input.phone,passwordHash,input.displayName);
  db.prepare('INSERT INTO account_contacts(user_id,email,phone,duplicate_acknowledged) VALUES(?,?,?,?)')
    .run(id,input.email,input.phone,duplicate?1:0);
  return loginIdentifier;
}
