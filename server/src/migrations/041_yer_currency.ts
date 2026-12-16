export const yerCurrencyMigration = `
INSERT INTO currencies(code,name_ar,name_en,minor_unit,is_active)
VALUES('YER','ريال يمني','Yemeni Rial',2,1)
ON CONFLICT(code) DO UPDATE SET
  name_ar=excluded.name_ar,
  name_en=excluded.name_en,
  minor_unit=excluded.minor_unit,
  is_active=1;
`;
