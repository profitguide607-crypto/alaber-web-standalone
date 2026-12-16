/**
 * Delivery pricing and shipment lifecycle.
 *
 * Pure so it can be tested exhaustively: delivery is the part of the order the
 * customer argues about, and an off-by-one in the free-shipping threshold is a
 * refund request on every order.
 */

export type DeliveryKind = 'flat' | 'weight' | 'free_over' | 'pickup';

export interface DeliveryMethod {
  id: string;
  kind: DeliveryKind;
  feeMinor: number;
  freeOverMinor?: number | null;
  perKgMinor?: number;
  minDays: number;
  maxDays: number;
  maxWeightG?: number | null;
  active: boolean;
  zoneId?: string | null;
}

export class DeliveryError extends Error {
  constructor(
    readonly code: 'inactive' | 'too_heavy' | 'bad_zone' | 'empty_cart',
    message: string,
  ) {
    super(message);
    this.name = 'DeliveryError';
  }
}

export interface QuoteInput {
  subtotalMinor: number;
  weightG: number;
  zoneId?: string | null;
}

export interface DeliveryQuote {
  methodId: string;
  feeMinor: number;
  etaDays: { min: number; max: number };
  freeShippingApplied: boolean;
}

export function quoteDelivery(method: DeliveryMethod, input: QuoteInput): DeliveryQuote {
  if (!method.active) {
    throw new DeliveryError('inactive', 'طريقة التوصيل غير متاحة حالياً');
  }
  if (input.subtotalMinor < 0) {
    throw new DeliveryError('empty_cart', 'قيمة السلة غير صحيحة');
  }
  if (method.zoneId && input.zoneId && method.zoneId !== input.zoneId) {
    throw new DeliveryError('bad_zone', 'طريقة التوصيل لا تخدم هذه المنطقة');
  }
  if (method.maxWeightG != null && input.weightG > method.maxWeightG) {
    throw new DeliveryError(
      'too_heavy',
      `الوزن ${input.weightG}غ يتجاوز حد ${method.maxWeightG}غ لهذه الطريقة`,
    );
  }

  let fee = 0;
  let freeApplied = false;
  switch (method.kind) {
    case 'pickup':
      fee = 0;
      break;
    case 'flat':
      fee = method.feeMinor;
      break;
    case 'weight': {
      const billableKg = Math.max(1, Math.ceil(input.weightG / 1000));
      fee = method.feeMinor + billableKg * (method.perKgMinor ?? 0);
      break;
    }
    case 'free_over':
      fee = method.feeMinor;
      if (method.freeOverMinor != null && input.subtotalMinor >= method.freeOverMinor) {
        fee = 0;
        freeApplied = true;
      }
      break;
  }

  return {
    methodId: method.id,
    feeMinor: fee,
    etaDays: { min: method.minDays, max: method.maxDays },
    freeShippingApplied: freeApplied,
  };
}

/** Cheapest offerable method, or null when the basket cannot be delivered. */
export function bestQuote(
  methods: DeliveryMethod[],
  input: QuoteInput,
): DeliveryQuote | null {
  const quotes: DeliveryQuote[] = [];
  for (const method of methods) {
    try {
      quotes.push(quoteDelivery(method, input));
    } catch {
      // A method that cannot serve this basket is skipped, not fatal.
    }
  }
  if (quotes.length === 0) return null;
  quotes.sort((a, b) => {
    if (a.feeMinor !== b.feeMinor) return a.feeMinor - b.feeMinor;
    return a.etaDays.max - b.etaDays.max;
  });
  return quotes[0];
}

export type ShipmentStatus =
  | 'created'
  | 'label_issued'
  | 'picked_up'
  | 'in_transit'
  | 'out_for_delivery'
  | 'delivered'
  | 'failed'
  | 'returned'
  | 'cancelled';

const FLOW: Record<ShipmentStatus, ShipmentStatus[]> = {
  created: ['label_issued', 'cancelled'],
  label_issued: ['picked_up', 'cancelled'],
  picked_up: ['in_transit', 'failed', 'returned'],
  in_transit: ['out_for_delivery', 'failed', 'returned'],
  out_for_delivery: ['delivered', 'failed'],
  failed: ['returned', 'out_for_delivery'],
  returned: [],
  delivered: [],
  cancelled: [],
};

export class ShipmentError extends Error {
  constructor(readonly code: 'illegal' | 'terminal', message: string) {
    super(message);
    this.name = 'ShipmentError';
  }
}

const TERMINAL: ShipmentStatus[] = ['delivered', 'returned', 'cancelled'];

export function canTransition(from: ShipmentStatus, to: ShipmentStatus): boolean {
  return FLOW[from].includes(to);
}

export function assertTransition(from: ShipmentStatus, to: ShipmentStatus): void {
  if (TERMINAL.includes(from)) {
    throw new ShipmentError('terminal', `الشحنة في حالة نهائية (${from}) ولا يمكن تغييرها`);
  }
  if (!canTransition(from, to)) {
    throw new ShipmentError('illegal', `لا يمكن الانتقال من ${from} إلى ${to}`);
  }
}

/** Order status implied by the furthest shipment state. */
export function orderStatusForShipment(status: ShipmentStatus): string | null {
  switch (status) {
    case 'delivered':
      return 'delivered';
    case 'out_for_delivery':
    case 'in_transit':
    case 'picked_up':
    case 'label_issued':
      return 'shipped';
    case 'returned':
      return 'returned';
    case 'cancelled':
      return null;
    default:
      return null;
  }
}

/** Arabic label for the customer-facing timeline. */
export function shipmentLabel(status: ShipmentStatus): string {
  const labels: Record<ShipmentStatus, string> = {
    created: 'تم إنشاء الشحنة',
    label_issued: 'تم إصدار بوليصة الشحن',
    picked_up: 'تم استلام الشحنة من المتجر',
    in_transit: 'الشحنة في الطريق',
    out_for_delivery: 'خارج للتوصيل',
    delivered: 'تم التوصيل',
    failed: 'تعذّر التوصيل',
    returned: 'أُعيدت للمتجر',
    cancelled: 'أُلغيت',
  };
  return labels[status];
}
