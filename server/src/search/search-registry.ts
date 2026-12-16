export type SearchSpec={topic:string;table:string;fields:string[];permission:string;screen:string;
  date:string;where?:string;category?:string;company?:string};
const accounting={permission:'accounting:read',screen:'screen:accounting'};
const purchasing={permission:'purchasing:write',screen:'screen:purchasing'};
const customerFields=['display_name','phone','email','customer_type'];
// Table/column names and SQL snippets are static allowlisted constants, never input.
export const SEARCH_SPECS:SearchSpec[]=[
 {topic:'products',table:'products',fields:['name_ar','name_en','sku','description_ar'],permission:'catalog:write',screen:'screen:catalog',date:'created_at',
  company:'EXISTS(SELECT 1 FROM company_product_prices cp JOIN product_variants v ON v.id=cp.variant_id WHERE cp.company_id=? AND v.product_id=t.id)',category:'category_id',where:"t.status IN ('active','draft')"},
 {topic:'customers',table:'customers',fields:customerFields,...accounting,screen:'screen:accounting',date:'created_at',where:'t.is_active=1'},
 {topic:'cash-customers',table:'customers',fields:customerFields,...accounting,screen:'screen:accounting',date:'created_at',where:"t.is_active=1 AND t.customer_type='cash'"},
 {topic:'credit-customers',table:'customers',fields:customerFields,...accounting,screen:'screen:accounting',date:'created_at',where:"t.is_active=1 AND t.customer_type='credit'"},
 {topic:'suppliers',table:'marketplace_partners',fields:['display_name','legal_name','partner_type'],...purchasing,date:'created_at',where:"t.partner_type='supplier' AND t.approval_status NOT IN ('rejected','suspended')"},
 {topic:'orders',table:'orders',fields:['order_number','status'],permission:'orders:read:any',screen:'screen:orders',date:'created_at'},
 {topic:'sales-invoices',table:'sales_invoices',fields:['invoice_number','status'],...accounting,screen:'screen:payments',date:'created_at'},
 {topic:'purchases',table:'purchase_orders',fields:['order_number','status'],...purchasing,date:'created_at'},
 {topic:'receipts',table:'payment_receipts',fields:['receipt_number','method'],...accounting,screen:'screen:payments',date:'received_at'},
 {topic:'accounts',table:'accounts',fields:['name_ar','name_en','code','account_type'],...accounting,date:'NULL',where:'t.is_active=1'},
 {topic:'banks',table:'bank_accounts',fields:['bank_name','account_last4'],...accounting,screen:'screen:accounting',date:'created_at',where:'t.is_active=1'},
 {topic:'wallets',table:'wallet_accounts',fields:['provider_name','account_last4'],...accounting,screen:'screen:accounting',date:'created_at',where:'t.is_active=1'},
 {topic:'warehouses',table:'warehouses',fields:['name_ar','name_en','code'],permission:'inventory:write',screen:'screen:inventory',date:'NULL',where:'t.is_active=1'},
 {topic:'journals',table:'journal_entries',fields:['entry_number','description'],...accounting,date:'occurred_at'},
 {topic:'cost-centers',table:'cost_centers',fields:['name_ar','name_en','code'],...accounting,date:'created_at',where:'t.is_active=1'},
 {topic:'returns',table:'purchase_returns',fields:['return_number','reference'],...purchasing,date:'created_at'},
 {topic:'categories',table:'categories',fields:['name_ar','name_en','slug'],permission:'catalog:write',screen:'screen:catalog',date:'NULL',where:'t.is_active=1',
  company:'EXISTS(SELECT 1 FROM products p JOIN product_variants v ON v.product_id=p.id JOIN company_product_prices cp ON cp.variant_id=v.id WHERE p.category_id=t.id AND cp.company_id=?)'},
 {topic:'delivery',table:'x7_delivery_methods',fields:['name','carrier','kind'],permission:'orders:read:any',screen:'screen:order-management',date:'ms:created_at_ms',where:'t.active=1'},
 {topic:'shipments',table:'x7_shipments',fields:['tracking_no','recipient_name','recipient_phone','status'],permission:'orders:read:any',screen:'screen:order-management',date:'ms:created_at_ms',
  company:'EXISTS(SELECT 1 FROM orders o WHERE o.id=t.order_id AND o.company_id=?)'},
];

