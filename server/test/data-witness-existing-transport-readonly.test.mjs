import 'reflect-metadata';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {createCipheriv,createHash,createHmac,randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {installNativeIdentityRoute,NATIVE_IDENTITY_IMPORT_PATH} from '../dist/http/native-identity-route.js';

// NEGATIVE COMPATIBILITY ONLY. Existing route, Fastify.inject in-process.
// NO listen/socket, no new API, no AppModule or DatabaseService, no SQLite,
// no user keys/enrollment/migrations or live transport/CAS claim.
function seal(payload,policy){
 const key=createHmac('sha256',Buffer.from(policy.secret,'hex')).update('alaber-native-identity-aead-v1').digest();
 const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
 cipher.setAAD(Buffer.from(policy.workspaceId));
 const encrypted=Buffer.concat([cipher.update(JSON.stringify(payload)),cipher.final()]);
 const sealedJson=JSON.stringify({iv:iv.toString('base64'),ciphertext:encrypted.toString('base64'),tag:cipher.getAuthTag().toString('base64')});
 key.fill(0);
 return {protocol:'native-identity-sealed-v1',sealedJson,proof:createHmac('sha256',Buffer.from(policy.secret,'hex')).update('request\0'+policy.workspaceId+'\0'+sealedJson).digest('hex')};
}
for(const protocol of ['data-witness-read-v1','data-witness-commit-v1','data-witness-status-v1']){
 for(const form of ['sealed','plaintext']){
  test('existing native transport rejects '+protocol+' '+form+' without database access or listener',async()=>{
   const app=Fastify({logger:false});
   let databaseTouches=0;
   const database=new Proxy({}, {get(){databaseTouches++;throw Error('database_access_forbidden');}});
   const secret=randomBytes(32).toString('hex');
   const policy={secret,proof:createHash('sha256').update(secret).digest('hex'),workspaceId:randomBytes(32).toString('hex')};
   installNativeIdentityRoute(app,database,policy);
   const payload={protocol,scope:policy.workspaceId,device:randomBytes(32).toString('base64url'),nonce:randomBytes(32).toString('hex'),issued_at:Date.now(),body:{},signature:randomBytes(64).toString('base64url')};
   try{
    const r=await app.inject({method:'POST',url:NATIVE_IDENTITY_IMPORT_PATH,remoteAddress:'127.0.0.1',headers:{'content-type':'application/json','x-alaber-private-import':'sealed-v1'},payload:form==='sealed'?seal(payload,policy):payload});
    assert.equal(r.statusCode,form==='sealed'?400:423);
    assert.notEqual(r.statusCode,200);
    assert.equal(r.json().code,form==='sealed'?'native_identity_import_rejected':'embedded_authority_binding_required');
    assert.equal(databaseTouches,0);
    assert.equal(app.server.listening,false);
   }finally{await app.close();}
  });
 }
}
test('no existing runtime entrypoint binds the witness; configured cloud URL is not native-channel authority',async()=>{
 const module=await readFile(new URL('../src/app.module.ts',import.meta.url),'utf8');
 const route=await readFile(new URL('../src/http/native-identity-route.ts',import.meta.url),'utf8');
 const transport=await readFile(new URL('../../app/lib/core/networking/native_identity_transport_io.dart',import.meta.url),'utf8');
 assert.equal(/WitnessService|data-witness/.test(module),false);
 assert.equal(/WitnessService|data-witness/.test(route),false);
 assert.ok(transport.includes("endpoint.host != '127.0.0.1'"));
 assert.ok(transport.includes("endpoint.resolve('native/identity/import')"));
 assert.ok(transport.includes("client.close(force: true)"));
});
