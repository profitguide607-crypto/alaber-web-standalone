import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { validateSync } from 'class-validator';
import { AddressDto } from './commerce.dto';

export const ADDRESS_PROTOCOL = 'address-outbox-v1';
type AddressRow = Record<string, unknown>;
export type AddressCommand = {
  protocol: string; action: 'create' | 'update' | 'delete'; id: string;
  actorId: string; requestHash: string; expectedRevision?: string;
  fields?: Record<string, unknown>;
};

/** Content revision is an optimistic concurrency token, never a balance/version migration. */
export function addressRevision(row: AddressRow): string {
  return createHash('sha256').update(JSON.stringify([
    row.id, row.user_id, row.recipient, row.phone, row.country_code, row.city, row.address_line,
  ])).digest('hex');
}
export function publicAddress(row: AddressRow): AddressRow {
  return { ...row, revision: addressRevision(row) };
}
function validId(id: string) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/.test(id)) {
    throw new BadRequestException('Invalid address identifier');
  }
}
export function addressFields(raw: Record<string, unknown>): AddressDto {
  const trim = (value:unknown) => typeof value === 'string' ? value.trim() : value;
  const dto = Object.assign(new AddressDto(), {
    recipient: trim(raw.recipient), phone: trim(raw.phone),
    countryCode: typeof raw.countryCode === 'string' ? raw.countryCode.trim().toUpperCase() : raw.countryCode,
    city: trim(raw.city), addressLine: trim(raw.addressLine),
  });
  if (validateSync(dto, { forbidUnknownValues: true }).length) {
    throw new BadRequestException('Invalid address fields');
  }
  // Keep request fingerprint identical across client/server: normalization is explicit at the UI boundary.
  return dto;
}
export function addressFingerprint(command: AddressCommand): string {
  const f = command.fields;
  const canonical = [ADDRESS_PROTOCOL, command.actorId, command.action, command.id,
    command.expectedRevision ?? null,
    f ? [f.recipient, f.phone, f.countryCode, f.city, f.addressLine] : null];
  return createHash('sha256').update(JSON.stringify(canonical)).digest('hex');
}

/** One existing database and one synchronous transaction cover mutation AND durable response. */
export function mutateAddress(db: DatabaseSync, userId: string, key: string, command: AddressCommand): AddressRow {
  validId(command.id);
  if (command.protocol !== ADDRESS_PROTOCOL || command.actorId !== userId ||
      !['create', 'update', 'delete'].includes(command.action) ||
      typeof key !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key)) {
    throw new BadRequestException('Invalid address operation identity');
  }
  if (command.action === 'create' ? command.expectedRevision != null :
      !/^[a-f0-9]{64}$/.test(command.expectedRevision ?? '')) {
    throw new BadRequestException('Address revision is required for changes');
  }
  const fields = command.action === 'delete' ? undefined : addressFields(command.fields ?? {});
  const expectedHash = addressFingerprint({ ...command, fields: fields ? { ...fields } : undefined });
  if (command.requestHash !== expectedHash) throw new ConflictException('Address request fingerprint differs');
  const scope = `address-v1:${userId}`;
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior = db.prepare('SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?')
      .get(scope, key) as {request_hash:string;response_json:string} | undefined;
    if (prior) {
      if (prior.request_hash !== expectedHash) throw new ConflictException('Address key was reused');
      const response = JSON.parse(prior.response_json) as AddressRow;
      db.exec('COMMIT');
      return response;
    }
    const current = db.prepare('SELECT * FROM customer_addresses WHERE id=? AND user_id=?')
      .get(command.id, userId) as AddressRow | undefined;
    if (command.action === 'create') {
      // No upsert: another operation must never rewrite a prior address or resurrect a deletion.
      const allocated = db.prepare("SELECT 1 FROM idempotency_records WHERE scope=? AND json_extract(response_json,'$.id')=? LIMIT 1")
        .get(scope, command.id);
      const exists = db.prepare('SELECT 1 FROM customer_addresses WHERE id=?').get(command.id);
      if (exists || allocated) throw new ConflictException('Address identifier already allocated');
      db.prepare('INSERT INTO customer_addresses(id,user_id,recipient,phone,country_code,city,address_line) VALUES(?,?,?,?,?,?,?)')
        .run(command.id,userId,fields!.recipient,fields!.phone,fields!.countryCode.toUpperCase(),fields!.city,fields!.addressLine);
    } else {
      if (!current) throw new NotFoundException('Address is unavailable');
      if (addressRevision(current) !== command.expectedRevision) throw new ConflictException('Address changed; refresh and review');
      if (command.action === 'update') {
        db.prepare('UPDATE customer_addresses SET recipient=?,phone=?,country_code=?,city=?,address_line=? WHERE id=? AND user_id=?')
          .run(fields!.recipient,fields!.phone,fields!.countryCode.toUpperCase(),fields!.city,fields!.addressLine,command.id,userId);
      } else db.prepare('DELETE FROM customer_addresses WHERE id=? AND user_id=?').run(command.id,userId);
    }
    const saved = command.action === 'delete' ? {id:command.id,user_id:userId,deleted:true} :
      publicAddress(db.prepare('SELECT * FROM customer_addresses WHERE id=? AND user_id=?').get(command.id,userId) as AddressRow);
    db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)')
      .run(scope,key,expectedHash,JSON.stringify(saved));
    db.exec('COMMIT');
    return saved;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
