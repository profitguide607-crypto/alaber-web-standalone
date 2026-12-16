import { CustomerReceiptService } from '../commerce/customer-receipt.service';
import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { CommerceService } from '../commerce/commerce.service';
import { SyncOperationDto } from './sync.dto';

@Injectable()
export class CommerceSyncApplier {
  constructor(
    private readonly database: DatabaseService,
    private readonly commerce: CommerceService,
    @Optional() private readonly receipts?:CustomerReceiptService,
  ) {}

  apply(userId: string, operation: SyncOperationDto): unknown {
    const payload = operation.payload;
    switch (operation.entityType) {
      case 'address':
        return this.address(userId, operation.operation, operation.entityId, payload);
      case 'cart_line':
        return this.cartLine(userId, operation, payload);
      case 'order':
        return this.order(userId, operation, payload);
      default:
        throw new BadRequestException(`Unsupported commerce sync entity: ${operation.entityType}`);
    }
  }

  private address(_userId:string,_operation:string,_entityId:string,_payload:Record<string,unknown>):never {
    throw new BadRequestException('address_outbox_requires_canonical_endpoint_and_legacy_review');
  }

  private cartLine(_userId:string,_operation:SyncOperationDto,_payload:Record<string,unknown>):never {
    throw new BadRequestException('cart_outbox_requires_canonical_endpoint_and_legacy_review');
  }

  private order(userId: string, operation: SyncOperationDto, payload: Record<string, unknown>): unknown {
    const action = this.string(payload, 'sync_action');
    if (action === 'customer_receipt') {
      if(operation.operation!=='update'||!this.receipts) throw new BadRequestException('Customer receipt sync requires update and receipt service');
      const id=this.string(payload,'orderId','order_id')??operation.entityId;
      const mode=this.required(payload,'receipt_mode');
      if(mode!=='paid'&&mode!=='credit') throw new BadRequestException('Invalid receipt mode');
      this.receipts.confirmUser(userId,id,{mode,undertaking:this.string(payload,'undertaking')});
      return this.commerce.syncOrderSnapshot(userId,id);
    }
    if (action === 'order_status') {
      if (operation.operation !== 'update') throw new BadRequestException('Order status sync action must use update');
      const id = this.string(payload, 'orderId', 'order_id') ?? operation.entityId;
      this.commerce.changeStatus(userId, id, this.required(payload, 'status'), operation.operationId);
      return this.commerce.syncOrderSnapshot(userId, id);
    }
    if (action === 'shipment_status') {
      if (operation.operation !== 'update') throw new BadRequestException('Shipment status sync action must use update');
      const id = this.string(payload, 'orderId', 'order_id') ?? operation.entityId;
      this.commerce.changeShipmentStatus(userId, id, this.required(payload, 'shipment_status') as 'in_transit' | 'delivery_failed');
      return this.commerce.syncOrderSnapshot(userId, id);
    }
    throw new BadRequestException('legacy_checkout_requires_canonical_endpoint_and_review');
  }

  private required(payload: Record<string, unknown>, key: string, alternate?: string): string {
    const value = this.string(payload, key, alternate);
    if (!value) throw new BadRequestException(`Sync payload field ${key} is required`);
    return value;
  }

  private string(payload: Record<string, unknown>, key: string, alternate?: string): string | undefined {
    const value = payload[key] ?? (alternate ? payload[alternate] : undefined);
    return typeof value === 'string' && value.trim() ? value.trim() : undefined;
  }

  private integer(payload: Record<string, unknown>, key: string): number {
    const value = payload[key];
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
      throw new BadRequestException(`Sync payload field ${key} must be a positive integer`);
    }
    return value;
  }
}
