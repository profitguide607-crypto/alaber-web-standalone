import {createInterface} from 'node:readline';
import {harness} from './native-definition-http.mjs';
import {CompanyUsersAdminService} from '../../dist/accounting/company-users-admin.service.js';
const input=createInterface({input:process.stdin});let h;
try{
 for await(const line of input){
  const c=JSON.parse(line);
  if(!h){
   if(!/^[a-f0-9]{64}$/.test(c.secret)||!/^[a-f0-9]{64}$/.test(c.workspaceId))throw new Error('invalid_test_bootstrap');
   h=await harness({workspaceId:c.workspaceId,secret:c.secret,initializeIdentity:false});console.log(JSON.stringify({event:'ready',root:h.root}));continue;
  }
  if(c.action==='stop')break;
  if(c.action!=='revoke')throw new Error('invalid_test_control');
  for(const table of ['orders','sales_invoices','journal_entries'])if(h.db.prepare(`SELECT count(*) n FROM ${table}`).get().n!==0)throw new Error('metadata_only_required');
  const role=h.db.prepare('SELECT r.code FROM user_company_roles u JOIN roles r ON r.id=u.role_id WHERE u.user_id=? AND u.company_id=?').get(c.userId,c.companyId);
  if(!role)throw new Error('metadata_binding_missing');
  h.app.get(CompanyUsersAdminService).removeRole(c.ownerId,c.companyId,c.userId,role.code);
  console.log(JSON.stringify({event:'revoked'}));
 }
}finally{if(h)await h.close();input.close();}
