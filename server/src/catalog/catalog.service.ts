import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { CatalogQueryDto } from './catalog.dto';

const PRODUCT_SORT_SQL = {
  newest: 'p.created_at DESC,p.id DESC',
  price_asc: 'price_minor ASC,p.id ASC',
  price_desc: 'price_minor DESC,p.id ASC',
  name: 'p.name_ar COLLATE NOCASE ASC,p.id ASC',
} as const;

@Injectable()
export class CatalogService {
  constructor(private readonly store: DatabaseService) {}

  categories() {
    return this.store.database.prepare(`SELECT id,parent_id,slug,name_ar,name_en
      FROM categories WHERE is_active=1 ORDER BY sort_order,name_ar`).all();
  }

  companies() {
    return this.store.database.prepare(`SELECT id,code,name_ar,name_en,functional_currency AS currency
      FROM companies WHERE is_active=1 AND functional_currency IS NOT NULL ORDER BY name_ar`).all();
  }

  brands() {
    return this.store.database.prepare(`SELECT slug,name FROM brands WHERE is_active=1 ORDER BY name COLLATE NOCASE,slug`).all();
  }

  storefrontWarehouses(companyId:string) {
    return this.store.database.prepare(`SELECT id,code,name_ar,name_en FROM warehouses
      WHERE company_id=? AND is_active=1 AND storefront_enabled=1 ORDER BY is_default DESC,code`).all(companyId);
  }

  products(query: CatalogQueryDto) {
    if(query.warehouseId&&!query.companyId) throw new BadRequestException('companyId is required with warehouseId');
    const where = ["p.status='active'"];
    const values: (string | number)[] = [];
    if (query.q) { where.push('(p.name_ar LIKE ? OR p.name_en LIKE ? OR p.sku LIKE ?)'); const term = `%${query.q}%`; values.push(term,term,term); }
    if (query.category) { where.push('c.slug=?'); values.push(query.category); }
    if (query.brand) { where.push('b.slug=?'); values.push(query.brand); }
    if (query.minPrice !== undefined) { where.push('COALESCE(cpr.amount_minor,pr.amount_minor)>=?'); values.push(query.minPrice); }
    if (query.maxPrice !== undefined) { where.push('COALESCE(cpr.amount_minor,pr.amount_minor)<=?'); values.push(query.maxPrice); }
    const requestedLimit = query.limit ?? 30;
    const offset = query.offset ?? 0;
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) throw new BadRequestException('limit must be a positive integer');
    if (!Number.isSafeInteger(offset) || offset < 0) throw new BadRequestException('offset must be a non-negative safe integer');
    const limit = Math.min(requestedLimit, 100);
    const sortSql = PRODUCT_SORT_SQL[query.sort ?? 'newest'] ?? PRODUCT_SORT_SQL.newest;
    const items = this.store.database.prepare(`SELECT p.id,p.sku,p.slug,p.name_ar,p.name_en,
      c.name_ar AS category_name,b.name AS brand_name,MIN(COALESCE(cpr.amount_minor,pr.amount_minor)) AS price_minor,
      COALESCE(cpr.currency,pl.currency) AS currency,
      (SELECT url FROM product_images pi WHERE pi.product_id=p.id ORDER BY pi.is_primary DESC,pi.sort_order LIMIT 1) AS image_url,
      CASE WHEN MAX(CASE WHEN v.item_kind='service' THEN 1 ELSE 0 END)=1 THEN 1
        WHEN MAX(CASE WHEN v.item_kind='bundle' AND EXISTS(SELECT 1 FROM bundle_components bc WHERE bc.bundle_variant_id=v.id)
          AND EXISTS(SELECT 1 FROM warehouses w WHERE w.is_active=1 AND w.storefront_enabled=1
          AND (? IS NULL OR w.company_id=?) AND (? IS NULL OR w.id=?) AND NOT EXISTS(
            SELECT 1 FROM bundle_components bc WHERE bc.bundle_variant_id=v.id AND NOT EXISTS(
              SELECT 1 FROM inventory_balances b WHERE b.company_id=w.company_id AND b.warehouse_id=w.id
                AND b.variant_id=bc.component_variant_id AND b.on_hand-b.reserved>=bc.quantity))) THEN 1 ELSE 0 END)=1 THEN 1
        WHEN MAX(COALESCE(i.on_hand-i.reserved,0))>0 THEN 1 ELSE 0 END AS in_stock
      FROM products p LEFT JOIN categories c ON c.id=p.category_id
      LEFT JOIN brands b ON b.id=p.brand_id
      LEFT JOIN product_variants v ON v.product_id=p.id AND v.is_active=1
      LEFT JOIN companies co ON co.id=?
      LEFT JOIN company_product_prices cpr ON cpr.company_id=co.id AND cpr.variant_id=v.id
        AND cpr.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id
          AND cp.variant_id=v.id AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      LEFT JOIN price_lists pl ON pl.is_default=1
      LEFT JOIN product_prices pr ON pr.variant_id=v.id AND pr.price_list_id=pl.id
        AND (co.functional_currency IS NULL OR co.functional_currency=pl.currency)
        AND pr.valid_from=(SELECT MAX(pp.valid_from) FROM product_prices pp
          WHERE pp.variant_id=v.id AND pp.price_list_id=pl.id
          AND pp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (pp.valid_until IS NULL OR pp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      LEFT JOIN inventory_balances i ON i.variant_id=v.id AND (? IS NULL OR i.company_id=?) AND (? IS NULL OR i.warehouse_id=?)
        AND EXISTS(SELECT 1 FROM warehouses iw WHERE iw.id=i.warehouse_id AND iw.company_id=i.company_id
          AND iw.is_active=1 AND iw.storefront_enabled=1)
      WHERE ${where.join(' AND ')} GROUP BY p.id ${query.inStockOnly ? 'HAVING in_stock=1' : ''}
      ORDER BY ${sortSql} LIMIT ? OFFSET ?`)
      .all(query.companyId??null,query.companyId??null,query.warehouseId??null,query.warehouseId??null,query.companyId??null,
        query.companyId??null,query.companyId??null,query.warehouseId??null,query.warehouseId??null,...values,limit,offset);
    return { items, limit, offset };
  }

  product(idOrSlug: string,scope:{companyId?:string;warehouseId?:string}={}) {
    if(scope.warehouseId&&!scope.companyId) throw new BadRequestException('companyId is required with warehouseId');
    const product = this.store.database.prepare(`SELECT p.id,p.sku,p.slug,p.name_ar,p.name_en,p.description_ar,
      c.name_ar AS category_name,b.name AS brand_name FROM products p
      LEFT JOIN categories c ON c.id=p.category_id LEFT JOIN brands b ON b.id=p.brand_id
      WHERE p.status='active' AND (p.id=? OR p.slug=?)`).get(idOrSlug,idOrSlug);
    if (!product) throw new NotFoundException('Product not found');
    const variants = this.store.database.prepare(`SELECT v.id,v.sku,v.name,v.attributes_json,v.item_kind,
      COALESCE(cpr.amount_minor,pr.amount_minor) AS price_minor,COALESCE(cpr.currency,pl.currency) AS currency,
      CASE WHEN v.item_kind='service' THEN 1
        WHEN v.item_kind='bundle' AND EXISTS(SELECT 1 FROM bundle_components bc WHERE bc.bundle_variant_id=v.id)
          AND EXISTS(SELECT 1 FROM warehouses w WHERE w.is_active=1 AND w.storefront_enabled=1
          AND (? IS NULL OR w.company_id=?) AND (? IS NULL OR w.id=?) AND NOT EXISTS(
            SELECT 1 FROM bundle_components bc WHERE bc.bundle_variant_id=v.id AND NOT EXISTS(
              SELECT 1 FROM inventory_balances b WHERE b.company_id=w.company_id AND b.warehouse_id=w.id
                AND b.variant_id=bc.component_variant_id AND b.on_hand-b.reserved>=bc.quantity))) THEN 1
        WHEN COALESCE(i.on_hand-i.reserved,0)>0 THEN 1 ELSE 0 END AS in_stock
      FROM product_variants v LEFT JOIN companies co ON co.id=?
      LEFT JOIN company_product_prices cpr ON cpr.company_id=co.id AND cpr.variant_id=v.id
        AND cpr.valid_from=(SELECT MAX(cp.valid_from) FROM company_product_prices cp WHERE cp.company_id=co.id
          AND cp.variant_id=v.id AND cp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (cp.valid_until IS NULL OR cp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      LEFT JOIN price_lists pl ON pl.is_default=1
      LEFT JOIN product_prices pr ON pr.variant_id=v.id AND pr.price_list_id=pl.id
        AND (co.functional_currency IS NULL OR co.functional_currency=pl.currency)
        AND pr.valid_from=(SELECT MAX(pp.valid_from) FROM product_prices pp
          WHERE pp.variant_id=v.id AND pp.price_list_id=pl.id
          AND pp.valid_from<=strftime('%Y-%m-%dT%H:%M:%fZ','now')
          AND (pp.valid_until IS NULL OR pp.valid_until>strftime('%Y-%m-%dT%H:%M:%fZ','now')))
      LEFT JOIN inventory_balances i ON i.variant_id=v.id AND (? IS NULL OR i.company_id=?) AND (? IS NULL OR i.warehouse_id=?)
        AND EXISTS(SELECT 1 FROM warehouses iw WHERE iw.id=i.warehouse_id AND iw.company_id=i.company_id
          AND iw.is_active=1 AND iw.storefront_enabled=1)
      WHERE v.product_id=? AND v.is_active=1`).all(scope.companyId??null,scope.companyId??null,
      scope.warehouseId??null,scope.warehouseId??null,scope.companyId??null,scope.companyId??null,scope.companyId??null,
      scope.warehouseId??null,scope.warehouseId??null,product.id);
    const images = this.store.database.prepare(`SELECT url,alt_text,sort_order FROM product_images
      WHERE product_id=? ORDER BY sort_order`).all(product.id);
    return { ...product, variants, images };
  }
}
