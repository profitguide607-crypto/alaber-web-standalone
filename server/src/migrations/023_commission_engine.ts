export const commissionEngineMigration = `
ALTER TABLE order_commission_lines ADD COLUMN journal_entry_id TEXT REFERENCES journal_entries(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX idx_order_commission_rule ON order_commission_lines(order_id,rule_id) WHERE rule_id IS NOT NULL;
INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
SELECT 'account:'||c.id||':commission-expense',c.id,'5300','مصروف العمولات','Commission expense','expense','debit',c.id||':5000','commissions_expense',1
FROM companies c WHERE NOT EXISTS(SELECT 1 FROM accounts a WHERE a.company_id=c.id AND a.system_key='commissions_expense');
INSERT INTO accounts(id,company_id,code,name_ar,name_en,account_type,normal_balance,parent_account_id,system_key,is_posting)
SELECT 'account:'||c.id||':commission-payable',c.id,'2300','عمولات مستحقة الدفع','Commission payables','liability','credit',c.id||':2000','commissions_payable',1
FROM companies c WHERE NOT EXISTS(SELECT 1 FROM accounts a WHERE a.company_id=c.id AND a.system_key='commissions_payable');
`;
