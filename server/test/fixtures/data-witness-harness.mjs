// Isolated test fixture. Never loads production databases, secrets or hardware.
import {generateKeyPairSync,randomBytes} from 'node:crypto';
import {mkdtemp,mkdir,rm,readFile,writeFile,chmod,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {WitnessCrypto,nonce,digest,signed,verified,independent,ZERO} from '../../dist/data-witness/witness-crypto.js';
import {WitnessJournal} from '../../dist/data-witness/witness-journal.js';
import {WitnessService} from '../../dist/data-witness/witness-service.js';
import {TestNonRollbackAnchor} from './witness-anchor-model.mjs';
import {WitnessClientReference} from './data-witness-client.mjs';

async function fixture(){
 const directory=await mkdtemp(join(tmpdir(),'data-witness-isolated-'));
 const root=join(directory,'witness'),accounting=join(directory,'accounting'),chat=join(directory,'old-chat');for(const p of [root,accounting,chat])await mkdir(p,{mode:0o700});
 const server=generateKeyPairSync('ed25519'),client=generateKeyPairSync('ed25519'),audit=randomBytes(32),encryption=randomBytes(32),accountKey=randomBytes(32),chatKey=randomBytes(32),dataKey=randomBytes(32),localAudit=randomBytes(32);
 const anchor=new TestNonRollbackAnchor(),requiredAnchor=anchor.required();
 const crypto=new WitnessCrypto(server.privateKey,audit,encryption,[accountKey,chatKey,dataKey,localAudit]),journal=new WitnessJournal(root,crypto,[accounting,chat],requiredAnchor);
 const scope=nonce(),device=client.publicKey.export({format:'jwk'}).x;
 await journal.provision(scope,device,true);let service=new WitnessService(journal,client.publicKey);
 const frame=(protocol,body)=>signed({protocol,scope,device,nonce:nonce(),issued_at:Date.now(),body},client.privateKey);
 const first=verified(await service.execute(frame('data-witness-read-v1',{})),server.publicKey),epoch=first.epoch;
 const requests=[];const ref=new WitnessClientReference({scope,device,epoch,signing:client.privateKey,serverPublic:server.publicKey,serverKeyId:crypto.keyId,dataKey,localAudit,forbiddenRoots:[accountKey,chatKey,audit,encryption,Buffer.from(server.privateKey.export({format:'jwk'}).d,'base64url')],send:async f=>{requests.push(f);return service.execute(f);}});
 return {directory,root,accounting,chat,anchor,requiredAnchor,crypto,journal,scope,device,frame,ref,requests,server,client,audit,encryption,accountKey,chatKey,dataKey,localAudit,epoch,execute:f=>service.execute(f),restart(){service=new WitnessService(new WitnessJournal(root,crypto,[accounting,chat],requiredAnchor),client.publicKey);},async close(){await rm(directory,{recursive:true,force:true});}};
}

export {fixture};
