import { createHash } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { DatabaseService } from '../database.service';

type OrderStatusResult = { id: string; status: string };

export function createOrderStatusIdempotency(
  database: DatabaseService['database'],
  actorId: string,
  operationId: string,
  orderId: string,
  status: string,
) {
  const scope = `sync-order-status:${actorId}`;
  const requestHash = createHash('sha256').update(JSON.stringify({ orderId, status })).digest('hex');
  return {
    read(): OrderStatusResult | undefined {
      const previous = database.prepare(
        'SELECT request_hash,response_json FROM idempotency_records WHERE scope=? AND idempotency_key=?',
      ).get(scope, operationId) as { request_hash: string; response_json: string | null } | undefined;
      if (!previous) return undefined;
      if (previous.request_hash !== requestHash) {
        throw new ConflictException('Idempotency key reused with different order status');
      }
      return JSON.parse(previous.response_json ?? '{}') as OrderStatusResult;
    },
    save(result: OrderStatusResult): void {
      database.prepare(
        'INSERT INTO idempotency_records(scope,idempotency_key,request_hash,response_json) VALUES(?,?,?,?)',
      ).run(scope, operationId, requestHash, JSON.stringify(result));
    },
  };
}
