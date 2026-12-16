import { randomUUID } from 'node:crypto';
import { DatabaseService } from './database.service';
import { logError } from './common/privacy-logger';

function bootstrap() {
  const email=process.env.BOOTSTRAP_ADMIN_EMAIL?.trim();
  if(!email) throw new Error('Set BOOTSTRAP_ADMIN_EMAIL to the pre-verified account email');
  const store=new DatabaseService();
  const db=store.database;
  db.exec('BEGIN IMMEDIATE');
  try {
    const user=db.prepare("SELECT id,status FROM users WHERE email=? COLLATE NOCASE").get(email) as {id:string;status:string}|undefined;
    if(!user||user.status!=='active') throw new Error('An active pre-verified user account is required');
    const exists=db.prepare("SELECT 1 FROM user_company_roles ur JOIN roles r ON r.id=ur.role_id WHERE r.code='admin' LIMIT 1").get();
    if(exists) throw new Error('An administrator already exists; bootstrap is one-time only');
    const role=db.prepare("SELECT id FROM roles WHERE code='admin'").get() as {id:string};
    db.prepare('INSERT INTO user_company_access(user_id,company_id,granted_by) SELECT ?,id,? FROM companies WHERE is_active=1')
      .run(user.id,user.id);
    db.prepare(`INSERT INTO user_company_roles(user_id,company_id,role_id,granted_by)
      SELECT ?,company_id,?,? FROM user_company_access WHERE user_id=?`).run(user.id,role.id,user.id,user.id);
    db.prepare(`INSERT INTO audit_log(id,actor_user_id,action,entity_type,entity_id,metadata_json)
      VALUES(?,?,'identity.first_admin_bootstrapped','user',?,?)`)
      .run(randomUUID(),user.id,user.id,JSON.stringify({companies:db.prepare('SELECT id FROM companies WHERE is_active=1').all()}));
    db.exec('COMMIT');
    process.stdout.write(`First administrator granted. Remove BOOTSTRAP_ADMIN_EMAIL from the environment.\n`);
  } catch(error) { db.exec('ROLLBACK'); throw error; }
  finally { store.onModuleDestroy(); }
}
try { bootstrap(); } catch(error) { logError(process.env.BOOTSTRAP_ADMIN_EMAIL?.trim() ? 'BOOTSTRAP_ADMIN_FAILED' : 'BOOTSTRAP_ADMIN_EMAIL_REQUIRED'); process.exitCode=1; }
