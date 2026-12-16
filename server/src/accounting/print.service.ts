import { Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { SalesService } from './sales.service';
import { CurrencyService } from './currency.service';

import { renderBusinessDocument } from '../printing/business-document';
type Invoice={invoice:Record<string,unknown>;lines:Record<string,unknown>[];taxes:Record<string,unknown>[];delivery?:Record<string,unknown>;aftercare?:Record<string,unknown>};

@Injectable()
export class PrintService {
  constructor(private readonly store:DatabaseService,private readonly sales:SalesService){}
  async invoicePdf(companyId:string,invoiceId:string):Promise<Buffer>{
    const data=this.data(companyId,invoiceId),invoice=data.invoice;
    const company=this.store.database.prepare(`SELECT name_ar,name_en,logo_url,address_line,city,country_code
      FROM companies WHERE id=?`).get(companyId) as Record<string,unknown>|undefined;
    if(!company)throw new NotFoundException('Company not found');
    const currency=String(invoice.currency),money=(value:unknown)=>this.money(Number(value),currency);
    return renderBusinessDocument({
      company,title:'فاتورة مبيعات',number:String(invoice.invoice_number),
      headline:{label:'إجمالي الفاتورة',value:money(invoice.total_minor)},
      metadata:[['رقم الفاتورة',String(invoice.invoice_number)],['رقم الطلب',String(invoice.order_number)],
        ['التاريخ',String(invoice.issued_at??invoice.created_at)],['العميل',String(invoice.customer_name)],
        ...(this.address(invoice.address_snapshot)?[['عنوان العميل',this.address(invoice.address_snapshot)] as [string,string]]:[]),
        ['الحالة',this.statusArabic(String(invoice.status))],...(data.aftercare?.failure_closure_id?[['متابعة التسليم','أغلق بعد فشل التسليم؛ المستند الأصلي محفوظ'] as [string,string]]:[]),...(data.delivery? [['فئة التوصيل',String(data.delivery.label)] as [string,string]]:[])],
      lines:data.lines.map(line=>({name:String(line.description_snapshot??line.name_snapshot??'')+(invoice.tax_display_mode==='line'?` — ضريبة السطر: ${money(line.tax_total_minor??0)}`:''),
        quantity:String(line.quantity),unit:money(line.unit_price_minor),total:money(line.line_total_minor)})),
      totals:[['مجموع أسعار البنود قبل الخصم',money(invoice.gross_subtotal_minor??data.lines.reduce((sum,line)=>sum+Number(line.line_total_minor),0))],['الخصم المعتمد',money(invoice.discount_minor??0)],['الصافي قبل الضريبة',money(invoice.net_subtotal_minor??invoice.subtotal_minor??data.lines.reduce((sum,line)=>sum+Number(line.line_total_minor),0))],
        ...(invoice.tax_display_mode==='none'?[]:data.taxes??[]).map(tax=>[`${tax.name_ar} (${tax.rate_bps===null?'':Number(tax.rate_bps)/100+'%'})`,money(tax.tax_amount_minor)] as [string,string]),
        ...(invoice.tax_display_mode==='none'?[]:[['إجمالي الضريبة',money(invoice.tax_total_minor??0)] as [string,string]]),['الإجمالي',money(invoice.total_minor)],...(data.aftercare?[['المتبقي بعد مستندات المتابعة',money(data.aftercare.outstanding_minor)],['رصيد عميل منشأ',money(data.aftercare.credit_created_minor)],['محجوز للصرف',money(data.aftercare.reserved_minor)],['صرف مرحل بدليل',money(data.aftercare.refunded_minor)]] as [string,string][]:[])],
      notice:'التوصيل، إن اختير، مدرج كبند خدمة مرة واحدة. هذه الفاتورة صادرة من سجل المبيعات المركزي. حالة السداد تعتمد على التحصيلات المسجلة.',
    });
  }
  invoiceThermal(companyId:string,invoiceId:string):Buffer {
    const data=this.data(companyId,invoiceId),i=data.invoice;
    const currency=String(i.currency),money=(value:unknown)=>this.money(Number(value),currency);
    const company=this.store.database.prepare('SELECT name_ar,name_en FROM companies WHERE id=?').get(companyId) as Record<string,unknown>|undefined;
    if(!company)throw new NotFoundException('Company not found');
    const companyName=String(company.name_ar||company.name_en||'').trim();
    if(!companyName)throw new NotFoundException('Company profile name is required before printing');
    const lines=[companyName,String(i.customer_name),'فاتورة مبيعات',String(i.invoice_number),String(i.issued_at??i.created_at)];
    const address=this.address(i.address_snapshot);if(address) lines.push(address);
    lines.push('--------------------------------');
    for(const line of data.lines) lines.push(String(line.description_snapshot??line.name_snapshot??'')+(i.tax_display_mode==='line'?` — ضريبة السطر: ${money(line.tax_total_minor??0)}`:''),
      `${line.quantity} × ${money(line.unit_price_minor)} = ${money(line.line_total_minor)}`);
    lines.push('--------------------------------','مجموع أسعار البنود قبل الخصم',money(i.gross_subtotal_minor??data.lines.reduce((sum,line)=>sum+Number(line.line_total_minor),0)),'الخصم المعتمد',money(i.discount_minor??0),'الصافي',money(i.net_subtotal_minor??i.subtotal_minor??data.lines.reduce((sum,line)=>sum+Number(line.line_total_minor),0)),...(i.tax_display_mode==='none'?[]:['إجمالي الضريبة',money(i.tax_total_minor??0)]),'الإجمالي',money(i.total_minor),this.statusArabic(String(i.status)),'\n\n');
    if(data.aftercare){if(data.aftercare.failure_closure_id)lines.push('أغلق بعد فشل التسليم؛ الأصل محفوظ');lines.push('المتبقي بعد المتابعة',money(data.aftercare.outstanding_minor),'رصيد عميل منشأ',money(data.aftercare.credit_created_minor),'محجوز للصرف',money(data.aftercare.reserved_minor),'صرف مرحل بدليل',money(data.aftercare.refunded_minor));}
    return Buffer.concat([Buffer.from([0x1b,0x40,0x1b,0x61,0x02]),Buffer.from(lines.join('\n'),'utf8'),Buffer.from([0x1d,0x56,0x00])]);
  }
  private data(companyId:string,invoiceId:string):Invoice { return this.sales.invoice(companyId,invoiceId) as Invoice; }
  private address(value:unknown){
    if(typeof value!=='string') return '';
    try{const parsed=JSON.parse(value) as Record<string,string>;return [parsed.city,parsed.address_line].filter(Boolean).join(' — ');}catch{return '';}
  }
  private statusArabic(status:string){return ({issued:'صادرة',partially_paid:'مدفوعة جزئياً',paid:'مدفوعة',cancelled:'ملغاة',draft:'مسودة'} as Record<string,string>)[status]??status;}
  private money(minor:number,currency:string){
    return new CurrencyService(this.store).formatAmount(minor,currency);
  }
}
