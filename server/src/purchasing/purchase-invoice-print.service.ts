import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { PurchaseOrderService } from './purchase-order.service';
import { CurrencyService } from '../accounting/currency.service';

import { renderBusinessDocument } from '../printing/business-document';
@Injectable()
export class PurchaseInvoicePrintService {
  constructor(private readonly store: DatabaseService, private readonly purchases: PurchaseOrderService) {}
  async pdf(companyId:string,orderId:string):Promise<Buffer>{
    const data=this.purchases.detail(companyId,orderId) as Record<string,any>;
    const company=this.store.database.prepare(`SELECT name_ar,name_en,logo_url,address_line,city,country_code
      FROM companies WHERE id=?`).get(companyId) as Record<string,unknown>|undefined;
    if(!company)throw new NotFoundException('Company not found');
    const currency=String(data.currency),money=(value:unknown)=>this.money(Number(value),currency);
    const status=({approved:'معتمد',draft:'مسودة',pending_approval:'بانتظار الموافقة',received:'مستلم',cancelled:'ملغى'} as Record<string,string>)[String(data.status)]??'قيد المعالجة';
    return renderBusinessDocument({
      company,title:'فاتورة مشتريات',number:String(data.order_number??data.id),
      headline:{label:'إجمالي الفاتورة',value:money(data.subtotal_minor)},
      metadata:[['رقم الفاتورة / الطلب',String(data.order_number??data.id)],
        ['المورد',String(data.supplier_name??data.supplier_partner_id)],['العملة',currency],['الحالة',status]],
      lines:(data.lines??[]).map((line:Record<string,unknown>)=>({
        name:String(line.description_snapshot??line.name_snapshot??line.product_name??line.variant_id),
        quantity:String(line.quantity),unit:money(line.unit_cost_minor),
        total:money(Number(line.quantity)*Number(line.unit_cost_minor)),
      })),
      totals:[['الإجمالي',money(data.subtotal_minor)]],
      notice:'المستند مرتبط بسجل المشتريات. حالة الدفع والاستلام تعتمد على العمليات المسجلة.',
    });
  }
  thermal(companyId: string, orderId: string): Buffer {
    const data = this.purchases.detail(companyId, orderId) as Record<string, any>;
    const company = this.store.database.prepare('SELECT name_ar,name_en FROM companies WHERE id=?').get(companyId) as Record<string,unknown>|undefined;
    if (!company) throw new NotFoundException('Company not found');
    const companyName = String(company.name_ar || company.name_en || '').trim();
    if (!companyName) throw new NotFoundException('Company profile name is required before printing');
    const currency = String(data.currency);
    const money = (value:unknown) => this.money(Number(value),currency);
    const status = ({approved:'معتمد',draft:'مسودة',pending_approval:'بانتظار الموافقة',received:'مستلم',cancelled:'ملغى'} as Record<string,string>)[String(data.status)] ?? 'قيد المعالجة';
    const lines = [companyName,'فاتورة مشتريات',String(data.order_number ?? data.id),`المورد: ${data.supplier_name ?? data.supplier_partner_id}`,'--------------------------------'];
    for (const line of (data.lines ?? [])) lines.push(String(line.description_snapshot ?? line.name_snapshot ?? line.product_name ?? line.variant_id),
      `${line.quantity} × ${money(line.unit_cost_minor)} = ${money(Number(line.quantity)*Number(line.unit_cost_minor))}`);
    lines.push('--------------------------------',`الإجمالي: ${money(data.subtotal_minor)}`,`الحالة: ${status}`,'\n\n');
    return Buffer.concat([Buffer.from([0x1b,0x40,0x1b,0x61,0x02]), Buffer.from(lines.join('\n'),'utf8'), Buffer.from([0x1d,0x56,0x00])]);
  }
  private money(minor:number,currency:string) { return new CurrencyService(this.store).formatAmount(minor,currency); }
}
