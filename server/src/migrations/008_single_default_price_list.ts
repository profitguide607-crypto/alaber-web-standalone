export const singleDefaultPriceListMigration = `
CREATE UNIQUE INDEX idx_single_default_price_list
ON price_lists(is_default) WHERE is_default=1;
`;
