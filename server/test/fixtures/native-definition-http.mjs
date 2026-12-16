import 'reflect-metadata';
import { createHash,createHmac,createCipheriv,randomBytes } from 'node:crypto';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter } from '@nestjs/platform-fastify';
import { AppModule } from '../../dist/app.module.js';
import { DatabaseService } from '../../dist/database.service.js';
import security from '../../dist/http/native-host-security.js';

export const digest=v=>createHash('sha256').update(v).digest('hex');
export const workspace=digest('definition-owner\0definition-device');
export const credential='{"salt":"AAECAwQFBgcICQoLDA0ODw==","hash":"HCj0jJn1W6TgoPUafbSddyMmYHwPjDnxmw7FcCGJWEs="}';
export function identityCommand(users){
 const manifestJson=JSON.stringify({protocol:'native-identity-import-v1',workspaceId:workspace,ownerId:'definition-owner',deviceId:'definition-device',users:[{
  id:'definition-owner',loginIdentifier:'definition-owner',loginPhone:null,contactEmail:'owner@example.invalid',contactPhone:null,displayName:'Existing definition owner',
  isActive:true,mustChangePassword:false,isWorkspaceOwner:true,credential,scopes:[]},...(users??[])]});
 const requestHash=digest(manifestJson);return{protocol:'native-identity-import-v1',manifestJson,requestHash,operationId:'native-identity-'+requestHash,confirmed:true};
}
export function definitionManifest(){return {protocol:'native-definition-manifest-v1',workspaceId:workspace,ownerId:'definition-owner',identityRequestHash:identityCommand().requestHash,
 companies:[{id:'local-definition-company',code:'LOCAL-DEF-1',nameAr:'شركة محايدة',nameEn:'Neutral company',functionalCurrency:'YER',active:true,source:{local_only:true}}],
 accounts:[{id:'local-definition-company:1000',companyId:'local-definition-company',code:'1000',nameAr:'الأصول',nameEn:'Assets',type:'asset',normalBalance:'debit',parentId:null,systemKey:null,posting:false,active:true,currencyMode:'multi',currencies:['YER','USD'],source:{role:'assets',fx_rate:1}},
  {id:'local-definition-company:1310',companyId:'local-definition-company',code:'1310',nameAr:'حساب المخزون',nameEn:'Inventory definition',type:'asset',normalBalance:'debit',parentId:'local-definition-company:1000',systemKey:null,posting:true,active:true,currencyMode:'multi',currencies:['YER','USD'],source:{role:'inventory_main',fx_rate:1}}],
 warehouses:[{id:'local-definition-company:main',companyId:'local-definition-company',code:'MAIN',nameAr:'المستودع',nameEn:'Warehouse',inventoryAccountId:'local-definition-company:1310',isDefault:true,storefrontEnabled:true,active:true,costCenterId:null,source:{local_only:true}}]};}
export function transfer(manifest,chunkSize=65536){
 const bytes=Buffer.from(JSON.stringify(manifest)),manifestHash=digest(bytes),totalChunks=Math.ceil(bytes.length/chunkSize);
 const base={workspaceId:workspace,ownerId:'definition-owner',identityRequestHash:manifest.identityRequestHash,transferId:'native-definitions-'+manifestHash,manifestHash,totalChunks,confirmed:true};
 return {bytes,manifestHash,totalChunks,base,
 status:{...base,protocol:'native-definition-status-v1'},commit:{...base,protocol:'native-definition-commit-v1'},
 chunks:Array.from({length:totalChunks},(_,index)=>{const part=bytes.subarray(index*chunkSize,Math.min(bytes.length,(index+1)*chunkSize));return{...base,protocol:'native-definition-chunk-v1',chunkIndex:index,chunkHash:digest(part),chunkBase64:part.toString('base64')};})};
}
export async function harness({users,workspaceId=workspace,secret:launchSecret,initializeIdentity=true}={}){
 const privateWorkspace=workspaceId,secret=launchSecret??randomBytes(32).toString('hex');
 const env={SQLITE_DATABASE_PATH:':memory:',AUTH_JWT_SECRET:randomBytes(48).toString('hex'),NODE_ENV:'test',EMBEDDED_HOST:'true',HOST:'127.0.0.1',
  REQUIRE_PAIRED_DEVICES:'true',HOST_LAUNCH_PROOF:digest(secret),HOST_PRIVATE_LAUNCH_SECRET:secret,HOST_WORKSPACE_ID:privateWorkspace};
 const before=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const app=await NestFactory.create(AppModule,new FastifyAdapter({bodyLimit:1024*1024}),{logger:false,abortOnError:false});
 const db=app.get(DatabaseService).database;security.installNativeHostQuarantine(app.getHttpAdapter().getInstance(),db);
 app.setGlobalPrefix('v1');await app.listen(0,'127.0.0.1');const root=await app.getUrl();
 async function send(body){
  const key=createHmac('sha256',Buffer.from(secret,'hex')).update('alaber-native-identity-aead-v1').digest(),iv=randomBytes(12);
  const cipher=createCipheriv('aes-256-gcm',key,iv);cipher.setAAD(Buffer.from(privateWorkspace));
  const ciphertext=Buffer.concat([cipher.update(JSON.stringify(body)),cipher.final()]);
  const sealedJson=JSON.stringify({iv:iv.toString('base64'),ciphertext:ciphertext.toString('base64'),tag:cipher.getAuthTag().toString('base64')});
  const proof=createHmac('sha256',Buffer.from(secret,'hex')).update('request\0'+privateWorkspace+'\0'+sealedJson).digest('hex');
  const response=await fetch(root+'/v1/native/identity/import',{method:'POST',headers:{'content-type':'application/json','x-alaber-private-import':'sealed-v1'},
    body:JSON.stringify({protocol:'native-identity-sealed-v1',sealedJson,proof}),signal:AbortSignal.timeout(20000)});
  const wire=await response.json();
  if(response.status!==200)return{status:response.status,body:wire};
  if(wire.proof!==createHmac('sha256',Buffer.from(secret,'hex')).update('response\0'+privateWorkspace+'\0'+wire.receiptJson).digest('hex'))throw new Error('Receipt MAC differs');
  return{status:200,body:JSON.parse(wire.receiptJson)};
 }
 if(initializeIdentity){const result=await send(identityCommand(users));if(result.status!==200)throw new Error('Identity setup rejected');}
 return {app,db,send,root,async close(){await app.close();for(const[k,v]of Object.entries(before)){if(v===undefined)delete process.env[k];else process.env[k]=v;}}};
}
