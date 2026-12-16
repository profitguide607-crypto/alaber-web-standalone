import { ConflictException } from '@nestjs/common';

/** Discount only merchandise. The approved delivery service is one undiscounted line. */
export function invoiceBases(lines:Array<{id:string;variant_id:string;line_total_minor:number}>,total:number,deliveryVariant?:string){
  if(!Number.isSafeInteger(total)||total<0||lines.some(l=>!Number.isSafeInteger(l.line_total_minor)||l.line_total_minor<0))throw new ConflictException('Unsafe invoice base');
  const shipping=deliveryVariant?lines.filter(l=>l.variant_id===deliveryVariant):[];
  if(deliveryVariant&&shipping.length!==1)throw new ConflictException('Exactly one shipping service line required');
  const fee=shipping[0]?.line_total_minor??0;
  const goods=lines.filter(l=>l!==shipping[0]);
  const goodsBase=goods.reduce((n,l)=>n+BigInt(l.line_total_minor),0n);
  const discounted=BigInt(total)-BigInt(fee);
  if(goodsBase<=0n||discounted<0n||discounted>goodsBase)throw new ConflictException('Invoice discount allocation differs from reviewed goods');
  let cumulativeBase=0n,allocatedBefore=0n;
  const bases=new Map<string,number>();
  goods.forEach(line=>{cumulativeBase+=BigInt(line.line_total_minor);const cumulativeAllocated=cumulativeBase*discounted/goodsBase;
    const allocated=cumulativeAllocated-allocatedBefore;allocatedBefore=cumulativeAllocated;bases.set(line.id,Number(allocated));});
  if(shipping.length)bases.set(shipping[0].id,fee);
  return lines.map(l=>({key:l.id,baseMinor:bases.get(l.id)!}));
}

/** Cumulative allocation prevents rounding drift/over-refunds across partial returns. */
export function returnedShare(total:number,oldQuantity:number,quantity:number,sourceQuantity:number){
  if(![total,oldQuantity,quantity,sourceQuantity].every(Number.isSafeInteger)||total<0||oldQuantity<0||quantity<1||sourceQuantity<1||oldQuantity+quantity>sourceQuantity)throw new ConflictException('Invalid cumulative return allocation');
  return Number(BigInt(total)*BigInt(oldQuantity+quantity)/BigInt(sourceQuantity)-BigInt(total)*BigInt(oldQuantity)/BigInt(sourceQuantity));
}
