import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { DatabaseService } from '../../dist/database.service.js';
import { importNativeIdentity } from '../../dist/auth/native-identity-import.js';
import { importNativeDefinitions } from '../../dist/auth/native-definition-import.js';
import { reconcileNativeDefinitions } from '../../dist/auth/native-definition-reconciliation.js';
import { bindNativeAccountKeys } from '../../dist/accounting/native-account-keys.js';
import { identityCommand,definitionManifest,transfer,workspace } from './native-definition-http.mjs';
export { workspace };
export function definitionJournalFixture(){
 const service=new DatabaseService(':memory:'),db=service.database;
 assert.equal(db.prepare('SELECT count(*) n FROM schema_migrations').get().n,84); // 84 ترحيلًا بعد إزالة آلية الحظر (78) وإضافة 084 (79)
 const identity=identityCommand(),manifest=definitionManifest(),secret=randomBytes(32).toString('hex');
 importNativeIdentity(db,identity,workspace);const first=transfer(manifest);for(const c of first.chunks)importNativeDefinitions(db,c,workspace);importNativeDefinitions(db,first.commit,workspace);
 const h={service,db,identity,manifest,secret,run:c=>reconcileNativeDefinitions(db,c,workspace,secret),close:()=>service.onModuleDestroy()};
 h.stage=next=>{const t=transfer(next),base={workspaceId:workspace,ownerId:'definition-owner',identity,identityRequestHash:identity.requestHash,transferId:'native-definition-reconcile-'+t.manifestHash,manifestHash:t.manifestHash,totalChunks:t.totalChunks};
  for(const chunk of t.chunks)h.run({...base,protocol:'native-definition-reconcile-chunk-v1',chunkIndex:chunk.chunkIndex,chunkHash:chunk.chunkHash,chunkBase64:chunk.chunkBase64});return base;};
 h.preview=next=>{const base=h.stage(next),command={...base,protocol:'native-definition-reconcile-preview-v1',challenge:randomBytes(32).toString('hex')};return {...command,protocol:'native-definition-reconcile-commit-v1',confirmed:true,preview:h.run(command)};};
 h.bind=(a=h.manifest.accounts[1],key='inventory_transit')=>{const c={protocol:'native-account-keys-review1-v1',workspaceId:workspace,ownerId:'definition-owner',identity,identityRequestHash:identity.requestHash,bindings:[{companyId:a.companyId,accountId:a.id,key,expected:{code:a.code,nameAr:a.nameAr,nameEn:a.nameEn,type:a.type,normalBalance:a.normalBalance,posting:a.posting,active:a.active,parentId:a.parentId,currencyMode:a.currencyMode,currencies:[...a.currencies].sort(),sourceKey:a.systemKey}}],challenge:randomBytes(32).toString('hex')},run=c=>bindNativeAccountKeys(db,c,workspace,secret);
  const first=run(c),second=run({...c,protocol:'native-account-keys-review2-v1',review1:first}),base={...c,review1:first,review2:second};
  const pre=run({...base,protocol:'native-account-keys-prepare-v1'});return run({...base,protocol:'native-account-keys-approval2-v1',approval1:pre,approved:true});};
 return h;
}
export const copy=v=>JSON.parse(JSON.stringify(v));
export function noBusiness(db){for(const table of ['orders','sales_invoices','journal_entries','journal_lines','payment_receipts','inventory_movements'])assert.equal(db.prepare(`SELECT count(*) n FROM ${table}`).get().n,0,table);assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);}
export function snapshot(db){return Object.fromEntries(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(r=>[r.name,db.prepare(`SELECT * FROM ${r.name} ORDER BY rowid`).all()]));}
