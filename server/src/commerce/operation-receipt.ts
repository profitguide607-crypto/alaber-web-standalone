import { BadRequestException } from '@nestjs/common';
import type { DatabaseSync } from 'node:sqlite';

/** Lookup is scoped to the authenticated actor, never a caller-supplied user/company. */
export function inspectOperationReceipt(db:DatabaseSync,actor:string,kind:string,key:string) {
  const scopes:Record<string,string>={address:'address-v1',cart:'cart-v1',checkout:'order'};
  if(!Object.hasOwn(scopes,kind)||typeof key!=='string'||key.length<16||key.length>128||/[\x00-\x1f]/.test(key))throw new BadRequestException('Invalid receipt lookup');
  const row=db.prepare('SELECT request_hash FROM idempotency_records WHERE scope=? AND idempotency_key=?')
    .get(`${scopes[kind]}:${actor}`,key) as {request_hash:string}|undefined;
  return {actorId:actor,operationId:key,kind,found:!!row,serverRequestHash:row?.request_hash??null,
    authoritativeFor:'this_server_receipt_only',automaticallySettled:false,automaticReconnectAllowed:false};
}
