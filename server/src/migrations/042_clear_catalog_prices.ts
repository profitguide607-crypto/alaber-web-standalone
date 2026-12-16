export const clearCatalogPricesMigration = `
DELETE FROM product_prices;
DROP TRIGGER company_price_no_delete;
DELETE FROM company_product_prices;
CREATE TRIGGER company_price_no_delete BEFORE DELETE ON company_product_prices
BEGIN SELECT RAISE(ABORT,'company price history cannot be deleted'); END;
`;
