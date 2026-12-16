// TEST ONLY IPC, no HTTP/API. Ephemeral fixtures; no keys written to disk/logs.
import {createInterface} from 'node:readline';
import {fixture} from './data-witness-harness.mjs';
const f=await fixture();
const roles={'device-signing':Buffer.from(f.client.privateKey.export({format:'jwk'}).d,'base64url'),'client-data':f.dataKey,'client-audit':f.localAudit};
const {createHash}=await import('node:crypto');
const fp=b=>createHash('sha256').update(b).digest('hex');
process.stdout.write(JSON.stringify({scope:f.scope,device:f.device,epoch:f.epoch,serverKeyId:f.crypto.keyId,serverPublic:f.server.publicKey.export({format:'jwk'}).x,envelope:{format:'data-witness-keys-v1',scope:f.scope,roles:Object.fromEntries(Object.entries(roles).map(([k,v])=>[k,v.toString('base64url')]))},pins:Object.fromEntries(Object.entries(roles).map(([k,v])=>[k,fp(v)])),forbidden:[fp(f.accountKey),fp(f.chatKey)]})+'\n');
const lines=createInterface({input:process.stdin});
for await(const line of lines){try{process.stdout.write(JSON.stringify({ok:await f.execute(JSON.parse(line))})+'\n');}catch{process.stdout.write(JSON.stringify({error:'rejected'})+'\n');}}
await f.close();
