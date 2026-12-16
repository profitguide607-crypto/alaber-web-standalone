import type { DatabaseSync } from 'node:sqlite';
import { ConflictException } from '@nestjs/common';

/** Definition lookup only. Mirrors dispatch's configured warehouse account;
 * never aliases a posting account to the non-posting inventory control key.
 * No account creation, posting, reversal, history or balance mutation.
 */
export function deferredInventoryAccounts(db:DatabaseSync,companyId:string,warehouseId:string){
 const warehouse=db.prepare(`SELECT w.inventory_account_id FROM warehouses w
  JOIN companies c ON c.id=w.company_id AND c.is_active=1
  JOIN accounts a ON a.id=w.inventory_account_id AND a.company_id=w.company_id
  WHERE w.company_id=? AND w.id=? AND w.is_active=1 AND a.is_active=1 AND a.is_posting=1 AND a.account_type='asset'`).get(companyId,warehouseId);
 const transit=db.prepare(`SELECT id FROM accounts WHERE company_id=? AND system_key='inventory_transit'
  AND account_type='asset' AND normal_balance='debit' AND is_posting=1 AND is_active=1`).get(companyId);
 if(!warehouse||!transit||warehouse.inventory_account_id===transit.id)throw new ConflictException('Configured separate warehouse and transit inventory accounts required');
 return {inventoryAccountId:warehouse.inventory_account_id as string,transitAccountId:transit.id as string};
}
