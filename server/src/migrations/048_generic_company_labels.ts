export const genericCompanyLabelsMigration = `
UPDATE companies
SET name_ar='شركة A',name_en='Company A'
WHERE upper(hex(CAST(id AS BLOB)))='636F6D70616E792D616C61626572';
UPDATE companies
SET name_ar='شركة B',name_en='Company B'
WHERE upper(hex(CAST(id AS BLOB)))='636F6D70616E792D6E6F7661636C656172';

UPDATE accounts
SET name_ar='مخزون مستودع شركة A الرئيسي',
    name_en='Company A main warehouse inventory'
WHERE upper(hex(CAST(id AS BLOB)))='636F6D70616E792D616C616265723A31333031';
UPDATE accounts
SET name_ar='مخزون مستودع شركة B الرئيسي',
    name_en='Company B main warehouse inventory'
WHERE upper(hex(CAST(id AS BLOB)))='636F6D70616E792D6E6F7661636C6561723A31333031';
UPDATE accounts
SET name_ar='ذمم زوار شركة A',name_en='Company A guest receivable'
WHERE upper(hex(CAST(id AS BLOB)))='636F6D70616E792D616C616265723A61722D6775657374';
UPDATE accounts
SET name_ar='ذمم زوار شركة B',name_en='Company B guest receivable'
WHERE upper(hex(CAST(id AS BLOB)))='636F6D70616E792D6E6F7661636C6561723A61722D6775657374';

UPDATE users
SET email='guest-a@guest.invalid',display_name='زائر شركة A'
WHERE upper(hex(CAST(id AS BLOB)))='67756573742D757365722D616C61626572';
UPDATE users
SET email='guest-b@guest.invalid',display_name='زائر شركة B'
WHERE upper(hex(CAST(id AS BLOB)))='67756573742D757365722D6E6F7661636C656172';
UPDATE customers
SET display_name='زائر شركة A'
WHERE upper(hex(CAST(id AS BLOB)))='637573746F6D65723A636F6D70616E792D616C616265723A6775657374';
UPDATE customers
SET display_name='زائر شركة B'
WHERE upper(hex(CAST(id AS BLOB)))='637573746F6D65723A636F6D70616E792D6E6F7661636C6561723A6775657374';
`;
