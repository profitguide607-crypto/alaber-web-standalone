import { createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto';

export type NativeSealPolicy={workspaceId:string;secret:string};
const mac=(policy:NativeSealPolicy,direction:string,value:string)=>createHmac('sha256',Buffer.from(policy.secret,'hex'))
  .update(direction+'\u0000'+policy.workspaceId+'\u0000'+value).digest('hex');
const label='alaber-native-identity-aead-v1';

function equal(actual:unknown,expected:string) {
  return typeof actual==='string'&&/^[a-f0-9]{64}$/.test(actual)&&
    timingSafeEqual(Buffer.from(actual,'hex'),Buffer.from(expected,'hex'));
}
function b64(value:unknown,max:number):Buffer {
  if(typeof value!=='string'||value.length>max||! /^[A-Za-z0-9+/]*={0,2}$/.test(value))throw new Error('sealed');
  const result=Buffer.from(value,'base64');if(result.toString('base64')!==value)throw new Error('sealed');return result;
}

/** Never put the raw launch secret on the wire: an attacker that rebinds the
 * loopback port after a health check must not learn existing password verifiers.
 * The transcript authenticates workspace, direction, IV, ciphertext and tag.
 */
export function openNativeIdentity(value:unknown,policy:NativeSealPolicy):unknown {
  if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('sealed');
  const body=value as Record<string,unknown>;
  if(Object.keys(body).sort().join(',')!=='proof,protocol,sealedJson'||body.protocol!=='native-identity-sealed-v1'||
    typeof body.sealedJson!=='string'||Buffer.byteLength(body.sealedJson)>1048000||
    !equal(body.proof,mac(policy,'request',body.sealedJson)))throw new Error('sealed');
  const box=JSON.parse(body.sealedJson);
  if(!box||typeof box!=='object'||Object.keys(box).sort().join(',')!=='ciphertext,iv,tag')throw new Error('sealed');
  const iv=b64(box.iv,24),tag=b64(box.tag,32),ciphertext=b64(box.ciphertext,1048000);
  if(iv.length!==12||tag.length!==16)throw new Error('sealed');
  const key=createHmac('sha256',Buffer.from(policy.secret,'hex')).update(label).digest();
  let plain:Buffer|undefined;
  try {
    const decipher=createDecipheriv('aes-256-gcm',key,iv);decipher.setAAD(Buffer.from(policy.workspaceId));decipher.setAuthTag(tag);
    plain=Buffer.concat([decipher.update(ciphertext),decipher.final()]);
    if(plain.length>768*1024)throw new Error('sealed');return JSON.parse(plain.toString('utf8'));
  } finally {key.fill(0);plain?.fill(0);}
}

export function sealNativeIdentityReceipt(receipt:unknown,policy:NativeSealPolicy) {
  const receiptJson=JSON.stringify(receipt);
  return {protocol:'native-identity-sealed-ack-v1',receiptJson,proof:mac(policy,'response',receiptJson)};
}
