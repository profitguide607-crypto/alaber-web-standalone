import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

export const CART_PROTOCOL = 'cart-outbox-v1';
export type CartCommand = {protocol:string;actorId:string;action:'set'|'delete';companyId:string;warehouseId:string;variantId:string;quantity:number;expectedRevision:string;requestHash:string};
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export function cartRevision(db:DatabaseSync,userId:string):string {
  const cart=db.prepare('SELECT id,company_id,warehouse_id FROM carts WHERE user_id=?').get(userId) as {id:string;company_id:string;warehouse_id:string}|undefined;
  const items=cart?db.prepare('SELECT variant_id,quantity FROM cart_items WHERE cart_id=? ORDER BY variant_id').all(cart.id):[];
  const last=db.prepare('SELECT idempotency_key FROM idempotency_records WHERE scope=? ORDER BY rowid DESC LIMIT 1').get(`cart-v1:${userId}`);
  return digest([userId,cart?.id??null,cart?.company_id??null,cart?.warehouse_id??null,items,last?.idempotency_key??null]);
}
export function readCartSnapshot(db:DatabaseSync,userId:string,read:()=>unknown) {
  db.exec('BEGIN');
  try { const rows=read();const revision=cartRevision(db,userId);db.exec('COMMIT');return {rows,revision}; }
  catch(error){db.exec('ROLLBACK');throw error;}
}
export function cartFingerprint(c:CartCommand):string {
  return digest([CART_PROTOCOL,c.actorId,c.action,c.companyId,c.warehouseId,c.variantId,c.quantity,c.expectedRevision]);
}
export function mutateCart(db:DatabaseSync,userId:string,key:string,c:CartCommand,write:()=>unknown) {
  if(c.protocol!==CART_PROTOCOL||c.actorId!==userId||!['set','delete'].includes(c.action)||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/.test(key)|| !/^[a-f0-9]{64}$/.test(c.expectedRevision)||
    [c.companyId,c.warehouseId,c.variantId].some(id=>typeof id!=='string'||!id.trim()||id!==id.trim()||id.length>80)||
    !Number.isSafeInteger(c.quantity)||(c.action==='set'?(c.quantity<1||c.quantity>100):c.quantity!==0)) throw new BadRequestException('Invalid canonical cart command');
  const hash=cartFingerprint(c);
  if(c.requestHash!==hash) throw new ConflictException('Cart request fingerprint differs');
  const scope=`cart-v1:${userId}`;
  db.exec('BEGIN IMMEDIATE');
  try {
    const prior=db.prepare('SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?').get(scope,key) as {request_hash:string;response_json:string}|undefined;
    if(prior){if(prior.request_hash!==hash)throw new ConflictException('Cart key was reused');const saved=JSON.parse(prior.response_json);db.exec('COMMIT');return saved;}
    if(cartRevision(db,userId)!==c.expectedRevision)throw new ConflictException('Cart changed; refresh and review');
    const current=db.prepare('SELECT company_id,warehouse_id FROM carts WHERE user_id=?').get(userId) as {company_id:string;warehouse_id:string}|undefined;
    if(c.action==='delete'&&(!current||current.company_id!==c.companyId||current.warehouse_id!==c.warehouseId)) throw new ConflictException('Cart context changed');
    const rows=write();
    // Insert the command marker before computing the acknowledgement revision.
    db.prepare('INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)').run(scope,key,hash,'{}');
    const response={rows,revision:cartRevision(db,userId),owner_user_id:userId,company_id:c.companyId,warehouse_id:c.warehouseId};
    db.prepare('UPDATE idempotency_records SET response_json=? WHERE scope=? AND idempotency_key=?').run(JSON.stringify(response),scope,key);
    db.exec('COMMIT');return response;
  } catch(error){db.exec('ROLLBACK');throw error;}
}
