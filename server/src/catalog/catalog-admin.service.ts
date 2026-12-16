import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingService } from '../accounting/accounting.service';
import { DatabaseService } from '../database.service';

type Component={componentVariantId:string;quantity:number};
type VariantInput={id?:string;sku:string;name:string;priceMinor?:number;itemKind?:'stock'|'service'|'bundle';barcode?:string;qrCode?:string;manufactureDate?:string;expiryDate?:string};
@Injectable()
export class CatalogAdminService {
  constructor(private readonly store:DatabaseService,private readonly accounting:AccountingService){}
  listDrafts(userId:string,companyId:string){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    const rows=this.store.database.prepare(`SELECT p.id,p.sku,p.slug,p.name_ar,p.name_en,p.description_ar,p.status,p.updated_at,
      c.name_ar AS category_name_ar,c.name_en AS category_name_en,
      COUNT(v.id) AS variant_count,
      SUM(CASE WHEN v.item_kind='bundle' AND NOT EXISTS(SELECT 1 FROM bundle_components b WHERE b.bundle_variant_id=v.id) THEN 1 ELSE 0 END) AS missing_recipe_count
      FROM products p LEFT JOIN categories c ON c.id=p.category_id
      LEFT JOIN product_variants v ON v.product_id=p.id AND v.is_active=1
      WHERE p.status='draft' GROUP BY p.id ORDER BY p.updated_at DESC`).all();
    return {items:rows};
  }
  listProducts(userId:string,companyId:string,query=''){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    if(query.trim().length>120) throw new BadRequestException('Search query is too long');
    const escaped=query.trim().replace(/[!%_]/g,'!$&');
    const rows=this.store.database.prepare(`SELECT p.id,p.category_id,p.sku,p.slug,p.name_ar,p.name_en,p.description_ar,p.status,p.updated_at,
      c.name_ar AS category_name_ar,c.name_en AS category_name_en,
      v.id AS variant_id,v.sku AS variant_sku,v.name AS variant_name,v.barcode,v.qr_code,
      v.manufacture_date,v.expiry_date,
      price.amount_minor,COALESCE(price.currency,co.functional_currency) AS currency
      FROM products p LEFT JOIN categories c ON c.id=p.category_id
      LEFT JOIN product_variants v ON v.product_id=p.id AND v.is_active=1
      LEFT JOIN companies co ON co.id=?
      LEFT JOIN company_product_prices price ON price.company_id=co.id AND price.variant_id=v.id
        AND price.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id
          AND cp.variant_id=v.id AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      WHERE (?='' OR p.name_ar LIKE ? ESCAPE '!' OR p.name_en LIKE ? ESCAPE '!'
        OR p.sku LIKE ? ESCAPE '!' OR p.slug LIKE ? ESCAPE '!' OR v.sku LIKE ? ESCAPE '!')
      ORDER BY p.updated_at DESC,p.name_ar,v.sku LIMIT 200`).all(companyId,escaped,`%${escaped}%`,`%${escaped}%`,
        `%${escaped}%`,`%${escaped}%`,`%${escaped}%`);
    return {items:rows};
  }
  listRecipes(userId:string,companyId:string,productId?:string){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    const rows=this.store.database.prepare(`SELECT parent.id AS variant_id,parent.sku AS variant_sku,parent.name AS variant_name,
      p.id AS product_id,p.sku AS product_sku,p.name_ar AS product_name_ar,p.name_en AS product_name_en,
      bc.component_variant_id,child.sku AS component_sku,child.name AS component_name,bc.quantity
      FROM bundle_components bc JOIN product_variants parent ON parent.id=bc.bundle_variant_id
      JOIN products p ON p.id=parent.product_id JOIN product_variants child ON child.id=bc.component_variant_id
      WHERE parent.item_kind='bundle' AND (? IS NULL OR p.id=?)
      ORDER BY p.name_ar,parent.name,child.name`).all(productId??null,productId??null);
    const grouped=new Map<string,{productId:string;productSku:string;productNameAr:string;productNameEn:string|null;variantId:string;variantSku:string;variantName:string;components:unknown[]}>();
    for(const row of rows as any[]){const key=row.variant_id;let item=grouped.get(key);if(!item){item={productId:row.product_id,productSku:row.product_sku,productNameAr:row.product_name_ar,productNameEn:row.product_name_en,variantId:row.variant_id,variantSku:row.variant_sku,variantName:row.variant_name,components:[]};grouped.set(key,item);}item.components.push({variantId:row.component_variant_id,sku:row.component_sku,name:row.component_name,quantity:row.quantity});}
    return {items:[...grouped.values()]};
  }
  createCategory(userId:string,companyId:string,input:{id?:string;slug:string;nameAr:string;nameEn?:string;sortOrder?:number}){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    const id=input.id?.trim()||randomUUID();
    try{return this.transaction(()=>{
      this.store.database.prepare('INSERT INTO categories(id,slug,name_ar,name_en,sort_order) VALUES(?,?,?,?,?)')
        .run(id,input.slug,input.nameAr,input.nameEn??null,input.sortOrder??0);
      this.accounting.audit(userId,'catalog.category_created','category',id,{companyId,slug:input.slug});
      return {id,slug:input.slug,nameAr:input.nameAr};
    });}catch(error){if(String(error).includes('UNIQUE')) throw new ConflictException('Category slug already exists');throw error;}
  }
  createProduct(userId:string,companyId:string,input:{id?:string;categoryId:string;sku:string;slug:string;nameAr:string;nameEn?:string;descriptionAr?:string;variants:VariantInput[]}){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    if(!input.variants.length||input.variants.length>100||new Set(input.variants.map(v=>v.sku)).size!==input.variants.length)
      throw new BadRequestException('A product requires 1–100 uniquely identified variants');
    return this.transaction(()=>{
      const category=this.store.database.prepare('SELECT 1 FROM categories WHERE id=? AND is_active=1').get(input.categoryId);
      if(!category) throw new NotFoundException('Active category not found');
      if(this.store.database.prepare('SELECT 1 FROM products WHERE sku=? OR slug=?').get(input.sku,input.slug))
        throw new ConflictException('Product SKU or slug already exists');
      for(const variant of input.variants) if(this.store.database.prepare('SELECT 1 FROM product_variants WHERE sku=?').get(variant.sku))
        throw new ConflictException('Variant SKU already exists');
      const currency=this.companyCurrency(companyId);
      const id=input.id?.trim()||randomUUID();
      this.store.database.prepare(`INSERT INTO products(id,category_id,sku,slug,name_ar,name_en,description_ar,status)
        VALUES(?,?,?,?,?,?,?,'draft')`).run(id,input.categoryId,input.sku,input.slug,input.nameAr,input.nameEn??null,input.descriptionAr??'');
      const insertVariant=this.store.database.prepare(`INSERT INTO product_variants(
        id,product_id,sku,name,item_kind,barcode,qr_code,manufacture_date,expiry_date)
        VALUES(?,?,?,?,?,?,?,?,?)`);
      const insertPrice=this.store.database.prepare(`INSERT INTO company_product_prices(company_id,variant_id,currency,amount_minor,valid_from,created_by)
        VALUES(?,?,?,?,?,?)`);
      const variants=input.variants.map(variant=>{
        if(variant.priceMinor!==undefined&&(!Number.isSafeInteger(variant.priceMinor)||variant.priceMinor<0)) throw new BadRequestException('Variant prices must be safe non-negative integers');
        const variantId=variant.id?.trim()||randomUUID();
        insertVariant.run(variantId,id,variant.sku,variant.name,variant.itemKind??'stock',
          variant.barcode?.trim()||null,variant.qrCode?.trim()||null,
          variant.manufactureDate??null,variant.expiryDate??null);
        if(variant.priceMinor!==undefined) insertPrice.run(companyId,variantId,currency,variant.priceMinor,new Date().toISOString(),userId);
        return {id:variantId,sku:variant.sku,...(variant.priceMinor===undefined?{}:{priceMinor:variant.priceMinor})};
      });
      this.accounting.audit(userId,'catalog.product_created','product',id,{companyId,variants:variants.map(v=>v.id)});
      return {id,status:'draft',variants,currency};
    });
  }
  updateProduct(userId:string,companyId:string,productId:string,input:{categoryId?:string;sku?:string;slug?:string;nameAr?:string;nameEn?:string|null;descriptionAr?:string}){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    const fields=Object.keys(input).filter(key=>(input as Record<string,unknown>)[key]!==undefined);
    if(!fields.length) throw new BadRequestException('At least one product field is required');
    if(input.nameAr!==undefined&&input.nameAr.trim().length<2) throw new BadRequestException('Arabic product name is required');
    return this.transaction(()=>{
      const db=this.store.database;
      if(!db.prepare('SELECT 1 FROM products WHERE id=?').get(productId)) throw new NotFoundException('Product not found');
      if(input.categoryId!==undefined&&!db.prepare('SELECT 1 FROM categories WHERE id=? AND is_active=1').get(input.categoryId))
        throw new NotFoundException('Active category not found');
      if(input.sku!==undefined&&db.prepare('SELECT 1 FROM products WHERE sku=? AND id<>?').get(input.sku,productId))
        throw new ConflictException('Product SKU already exists');
      if(input.slug!==undefined&&db.prepare('SELECT 1 FROM products WHERE slug=? AND id<>?').get(input.slug,productId))
        throw new ConflictException('Product slug already exists');
      const columns:{[key:string]:string}={categoryId:'category_id',sku:'sku',slug:'slug',nameAr:'name_ar',nameEn:'name_en',descriptionAr:'description_ar'};
      const assignments=fields.map(key=>`${columns[key]}=?`);
      const values:(string|number|null)[]=fields.map(key=>key==='nameEn'&&input.nameEn===''?null:(input as Record<string,string|null|undefined>)[key]??null);
      assignments.push("updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')");
      db.prepare(`UPDATE products SET ${assignments.join(',')} WHERE id=?`).run(...values,productId);
      this.accounting.audit(userId,'catalog.product_updated','product',productId,{companyId,fields});
      return {productId,updatedFields:fields};
    });
  }
  setPrice(userId:string,companyId:string,variantId:string,amountMinor:number){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    if(!Number.isSafeInteger(amountMinor)||amountMinor<0) throw new BadRequestException('Price must be a safe non-negative integer');
    return this.transaction(()=>{
      const currency=this.companyCurrency(companyId);
      if(!this.store.database.prepare('SELECT 1 FROM product_variants WHERE id=? AND is_active=1').get(variantId))
        throw new NotFoundException('Active variant not found');
      const current=new Date().toISOString();
      const latest=this.store.database.prepare('SELECT MAX(valid_from) AS value FROM company_product_prices WHERE company_id=? AND variant_id=?')
        .get(companyId,variantId) as {value:string|null};
      const now=latest.value&&latest.value>=current?new Date(Date.parse(latest.value)+1).toISOString():current;
      this.store.database.prepare(`UPDATE company_product_prices SET valid_until=? WHERE company_id=? AND variant_id=?
        AND valid_from<? AND (valid_until IS NULL OR valid_until>?)`).run(now,companyId,variantId,now,now);
      this.store.database.prepare(`INSERT INTO company_product_prices(company_id,variant_id,currency,amount_minor,valid_from,created_by)
        VALUES(?,?,?,?,?,?)`).run(companyId,variantId,currency,amountMinor,now,userId);
      this.accounting.audit(userId,'catalog.price_changed','product_variant',variantId,{companyId,amountMinor,currency});
      return {variantId,amountMinor,currency,validFrom:now};
    });
  }
  publishProduct(userId:string,companyId:string,productId:string){
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    return this.transaction(()=>{
      this.companyCurrency(companyId);
      const product=this.store.database.prepare(`SELECT p.id FROM products p JOIN categories c ON c.id=p.category_id
        WHERE p.id=? AND c.is_active=1`).get(productId);
      if(!product) throw new NotFoundException('Product or active category not found');
      const variants=this.store.database.prepare(`SELECT v.id,v.item_kind,
        EXISTS(SELECT 1 FROM bundle_components b WHERE b.bundle_variant_id=v.id) AS has_recipe
        FROM product_variants v WHERE v.product_id=? AND v.is_active=1`).all(productId) as {id:string;item_kind:string;has_recipe:number}[];
      const companies=this.store.database.prepare('SELECT id,functional_currency FROM companies WHERE is_active=1').all() as
        {id:string;functional_currency:string|null}[];
      if(!companies.length||companies.some(company=>!company.functional_currency))
        throw new ConflictException('Every active company needs a functional currency before shared catalog publication');
      if(!variants.length||variants.some(v=>v.item_kind==='bundle'&&!v.has_recipe))
        throw new ConflictException('Every bundle variant needs a recipe before publication');
      const hasPrice=this.store.database.prepare(`SELECT 1 FROM company_product_prices
        WHERE company_id=? AND variant_id=? AND valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (valid_until IS NULL OR valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now'))
        UNION ALL SELECT 1 FROM product_prices p JOIN price_lists pl ON pl.id=p.price_list_id
          WHERE p.variant_id=? AND pl.is_default=1 AND pl.currency=? AND p.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
            AND (p.valid_until IS NULL OR p.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')) LIMIT 1`);
      for(const company of companies) for(const variant of variants) if(!hasPrice.get(company.id,variant.id,variant.id,company.functional_currency))
        throw new ConflictException(`No effective price for variant ${variant.id} in ${company.id}`);
      this.store.database.prepare(`UPDATE products SET status='active',updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?`).run(productId);
      this.accounting.audit(userId,'catalog.product_published','product',productId,{companyId,variants:variants.length});
      return {productId,status:'active',variantCount:variants.length};
    });
  }
  setComposition(userId:string,companyId:string,variantId:string,itemKind:'stock'|'service'|'bundle',components:Component[]) {
    this.accounting.assertCompanyPermission(userId,companyId,'catalog:write');
    if(itemKind==='bundle'&&(!components.length||components.length>100)) throw new BadRequestException('A bundle must have 1–100 components');
    if(itemKind!=='bundle'&&components.length) throw new BadRequestException('Only bundles can declare components');
    if(new Set(components.map(c=>c.componentVariantId)).size!==components.length
      ||components.some(c=>!Number.isInteger(c.quantity)||c.quantity<1||c.quantity>100000))
      throw new BadRequestException('Bundle components must be unique with positive integer quantities');
    const db=this.store.database;db.exec('BEGIN IMMEDIATE');
    try {
      const parent=db.prepare('SELECT item_kind FROM product_variants WHERE id=? AND is_active=1').get(variantId) as {item_kind:string}|undefined;
      if(!parent) throw new NotFoundException('Active variant not found');
      if(parent.item_kind!==itemKind) {
        const historical=db.prepare(`SELECT 1 FROM inventory_movements WHERE variant_id=? LIMIT 1`).get(variantId)
          ||db.prepare('SELECT 1 FROM sales_invoice_lines WHERE variant_id=? LIMIT 1').get(variantId);
        const balance=db.prepare('SELECT 1 FROM inventory_balances WHERE variant_id=? AND (on_hand>0 OR reserved>0) LIMIT 1').get(variantId);
        if(historical||balance) throw new ConflictException('Item kind is immutable after stock movement or sale');
      }
      const ids=new Set<string>();
      for(const component of components) {
        if(component.componentVariantId===variantId) throw new BadRequestException('Bundle cannot contain itself');
        const child=db.prepare(`SELECT v.item_kind,v.is_active,p.status FROM product_variants v JOIN products p ON p.id=v.product_id
          WHERE v.id=?`).get(component.componentVariantId) as {item_kind:string;is_active:number;status:string}|undefined;
        if(!child||child.item_kind!=='stock'||child.is_active!==1||child.status!=='active')
          throw new BadRequestException('Bundle components must be active stock variants');
        ids.add(component.componentVariantId);
      }
      db.prepare('UPDATE product_variants SET item_kind=? WHERE id=?').run(itemKind,variantId);
      db.prepare('DELETE FROM bundle_components WHERE bundle_variant_id=?').run(variantId);
      if(itemKind==='bundle') {
        const insert=db.prepare('INSERT INTO bundle_components(bundle_variant_id,component_variant_id,quantity) VALUES(?,?,?)');
        for(const component of components) insert.run(variantId,component.componentVariantId,component.quantity);
      }
      db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
        VALUES(?,?,'catalog.composition_updated','product_variant',?,?)`).run(randomUUID(),userId,variantId,
          JSON.stringify({companyId,itemKind,components:components.map(c=>({variantId:c.componentVariantId,quantity:c.quantity}))}));
      db.exec('COMMIT');
      return {variantId,itemKind,components:db.prepare('SELECT component_variant_id,quantity FROM bundle_components WHERE bundle_variant_id=? ORDER BY component_variant_id').all(variantId)};
    } catch(error){db.exec('ROLLBACK');throw error;}
  }
  private companyCurrency(companyId:string){
    const company=this.store.database.prepare('SELECT functional_currency FROM companies WHERE id=? AND is_active=1').get(companyId) as
      {functional_currency:string|null}|undefined;
    if(!company?.functional_currency) throw new ConflictException('Configure the company functional currency first');
    return company.functional_currency;
  }
  private transaction<T>(operation:()=>T):T{
    const db=this.store.database;db.exec('BEGIN IMMEDIATE');
    try{const result=operation();db.exec('COMMIT');return result;}catch(error){db.exec('ROLLBACK');throw error;}
  }
}
