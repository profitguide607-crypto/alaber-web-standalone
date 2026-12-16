import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { AccountingService } from '../accounting/accounting.service';
import { SEARCH_SPECS, SearchSpec } from './search-registry';
import { normalize, SearchQuery, validateSearch, normalizedLike } from './search-query';

type Hit={id:string;topic:string;title:string;subtitle:string;at:string|null;values:Record<string,string>};
@Injectable()
export class SearchService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService) {
    this.store.database.function('search_normalize',{deterministic:true},value=>normalize(String(value??'')));
  }
  private authorize(userId:string,company:string,spec:SearchSpec) {
    this.accounting.assertCompanyPermission(userId,company,spec.permission);
    this.accounting.assertCompanyPermission(userId,company,spec.screen);
    if(['receipts','sales-invoices'].includes(spec.topic)) this.accounting.assertCompanyPermission(userId,company,'payments:write');
    if(['banks','wallets','cost-centers'].includes(spec.topic)) this.accounting.assertCompanyPermission(userId,company,'companies:manage');
  }
  search(userId:string,company:string,query:SearchQuery,topic?:string) {
    validateSearch(query);
    if(!company||company.length>160) throw new BadRequestException('Company required');
    const requested=topic?SEARCH_SPECS.filter(s=>s.topic===topic):SEARCH_SPECS.filter(s=>!['cash-customers','credit-customers'].includes(s.topic));
    if(!requested.length) throw new BadRequestException('Unsupported search topic');
    const allowed=requested.filter(spec=>{
      try{this.authorize(userId,company,spec);return true;}
      catch(error){if(!(error instanceof ForbiddenException)||topic) throw error;return false;}
    });
    if(!allowed.length) throw new ForbiddenException('No permitted search domains');
    let total=0;
    const items:Hit[]=[];
    // Each topic is bounded. Fetching offset+limit per topic preserves a globally
    // stable title/topic/id page without unbounded scans into application memory.
    for(const spec of allowed) {
      const result=this.read(spec,company,query,query.offset+query.limit);
      total+=result.total;items.push(...result.items);
    }
    items.sort((a,b)=>a.title<b.title?-1:a.title>b.title?1:a.topic<b.topic?-1:a.topic>b.topic?1:a.id<b.id?-1:a.id>b.id?1:0);
    return {items:items.slice(query.offset,query.offset+query.limit),total,limit:query.limit,offset:query.offset,source:'server'};
  }
  publicProducts(company:string,query:SearchQuery) {
    validateSearch(query);this.publicCompany(company);
    const spec={...SEARCH_SPECS[0],where:"t.status='active'"};
    const result=this.read(spec,company,query,query.limit,query.offset);
    return {...result,limit:query.limit,offset:query.offset,source:'server'};
  }
  publicCompany(company:string) {
    const row=this.store.database.prepare('SELECT id,code,name_ar,name_en,functional_currency AS currency FROM companies WHERE id=? AND is_active=1').get(company);
    if(!row) throw new NotFoundException('Store not found');
    return row;
  }
  assertStoreProduct(company:string,id:string) {
    this.publicCompany(company);
    const row=this.store.database.prepare(`SELECT p.id FROM products p
      WHERE (p.id=? OR p.slug=?) AND p.status='active' AND EXISTS(
        SELECT 1 FROM product_variants v JOIN company_product_prices cp ON cp.variant_id=v.id
        WHERE v.product_id=p.id AND v.is_active=1 AND cp.company_id=?)`).get(id,id,company);
    if(!row) throw new NotFoundException('Store product not found');
  }
  publicDetails(company:string) {
    return {company:this.publicCompany(company),categories:this.store.database.prepare(`
      SELECT c.id,c.slug,c.name_ar,c.name_en FROM categories c WHERE c.is_active=1
      AND EXISTS(SELECT 1 FROM products p JOIN product_variants v ON v.product_id=p.id
        JOIN company_product_prices cp ON cp.variant_id=v.id
        WHERE p.category_id=c.id AND p.status='active' AND v.is_active=1 AND cp.company_id=?)
      ORDER BY c.sort_order,c.id`).all(company)};
  }
  private read(spec:SearchSpec,company:string,query:SearchQuery,limit:number,offset=0) {
    const clauses=[spec.company??'t.company_id=?'];
    const values:(string|number)[]=[company];
    if(spec.where) clauses.push(spec.where);
    for(const word of normalize(query.q).split(' ').filter(Boolean)) {
      let textClause=['id',...spec.fields].map(f=>`search_normalize(t.${f}) LIKE ? ESCAPE '!'`).join(' OR ');
      values.push(...['id',...spec.fields].map(()=>normalizedLike(word)));
      if(spec.topic==='products') {
        textClause+=` OR EXISTS(SELECT 1 FROM product_variants sv WHERE sv.product_id=t.id AND sv.is_active=1
          AND (search_normalize(sv.sku) LIKE ? ESCAPE '!' OR search_normalize(sv.barcode) LIKE ? ESCAPE '!' OR search_normalize(sv.qr_code) LIKE ? ESCAPE '!'))`;
        values.push(normalizedLike(word),normalizedLike(word),normalizedLike(word));
      }
      clauses.push(`(${textClause})`);
    }
    const date=spec.date==='NULL'?'NULL':spec.date.startsWith('ms:')?`datetime(t.${spec.date.slice(3)}/1000,'unixepoch')`:`t.${spec.date}`;
    if(query.from){clauses.push(`date(${date})>=?`);values.push(query.from);}
    if(query.to){clauses.push(`date(${date})<=?`);values.push(query.to);}
    if(query.category) {
      if(!spec.category) return {items:[],total:0};
      clauses.push(`t.${spec.category}=?`);values.push(query.category);
    }
    const where=clauses.join(' AND ');
    const total=Number((this.store.database.prepare(`SELECT COUNT(*) AS n FROM ${spec.table} t WHERE ${where}`).get(...values) as any).n);
    const title=`COALESCE(${spec.fields.map(f=>`NULLIF(t.${f},'')`).join(',')},t.id)`;
    const rows=this.store.database.prepare(`SELECT t.id,${spec.fields.map(f=>`t.${f}`).join(',')},${date} AS search_at
      FROM ${spec.table} t WHERE ${where} ORDER BY ${title},t.id LIMIT ? OFFSET ?`).all(...values,limit,offset) as Record<string,unknown>[];
    return {total,items:rows.map(row=>{
      const values:Record<string,string>={};
      for(const f of spec.fields) if(row[f]!=null) values[f]=String(row[f]);
      const title=spec.fields.map(f=>values[f]).find(Boolean)??String(row.id);
      return {id:String(row.id),topic:spec.topic,title,subtitle:Object.values(values).filter(v=>v!==title).slice(0,3).join(' · '),
        values,at:row.search_at==null?null:String(row.search_at)};
    })};
  }
}
