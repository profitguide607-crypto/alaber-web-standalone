import { ConflictException } from '@nestjs/common';
export type ReviewedCheckoutItem = { variantId: string; quantity: number };
export type ReviewedCheckoutPrice = { subtotalMinor: number; totalMinor: number; currency: string };
export function checkoutFingerprint(input: {
  addressId: string; companyId: string; warehouseId: string; targetCurrency: string; couponCode?: string;
  reviewedPrice?: ReviewedCheckoutPrice; reviewedItems?: ReviewedCheckoutItem[];
}): string {
  const items = input.reviewedItems?.map(({ variantId, quantity }) => ({ variantId, quantity }))
    .sort((a, b) => a.variantId.localeCompare(b.variantId));
  return JSON.stringify({ ...input, reviewedPrice: input.reviewedPrice ?? null, reviewedItems: items ?? null });
}
export function assertReviewedCart(input: {
  reviewedPrice?: ReviewedCheckoutPrice; reviewedItems?: ReviewedCheckoutItem[];
  lines: Array<{ variant_id: string; quantity: number }>; currency: string; subtotalMinor: number;
  totalMinor: number; discountMinor: number; couponCode?: string; offlineReplay?: boolean;
}): void {
  const { reviewedPrice: price, reviewedItems: items } = input;
  if (input.offlineReplay && (!price || !items)) throw new ConflictException('Reviewed cart snapshot is incomplete; review checkout online');
  if (!price && items) throw new ConflictException('Reviewed cart snapshot is incomplete; review checkout online');
  if (!price) return;
  if (price.currency !== input.currency || price.subtotalMinor !== input.subtotalMinor)
    throw new ConflictException('Reviewed cart price or currency changed; review checkout online');
  if (!items) {
    if (price.totalMinor !== input.totalMinor) throw new ConflictException('Checkout total changed from the reviewed amount; confirm checkout online');
    return;
  }
  const expected = items.map(({ variantId, quantity }) => ({ variantId, quantity })).sort((a, b) => a.variantId.localeCompare(b.variantId));
  const actual = input.lines.map(({ variant_id, quantity }) => ({ variantId: variant_id, quantity })).sort((a, b) => a.variantId.localeCompare(b.variantId));
  if (!expected.length || expected.some((item, index) => index > 0 && expected[index - 1].variantId === item.variantId) ||
    JSON.stringify(expected) !== JSON.stringify(actual))
    throw new ConflictException('Reviewed cart items, quantity, price, or currency changed; review checkout online');
  if (!Number.isSafeInteger(price.totalMinor) || price.totalMinor < 0 ||
    (input.offlineReplay && (!!input.couponCode || input.discountMinor !== 0 || input.totalMinor !== price.totalMinor)) ||
    (!input.offlineReplay && !input.couponCode && input.totalMinor !== price.totalMinor))
    throw new ConflictException('Checkout total changed from the reviewed amount; confirm checkout online');
}
