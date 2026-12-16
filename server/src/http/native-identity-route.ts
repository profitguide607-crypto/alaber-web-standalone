import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { HttpException } from '@nestjs/common';
import { reconcileNativeCompanySettings } from '../accounting/native-company-settings-reconcile';
import { reconcileNativeCompanyPolicy } from '../accounting/native-company-policy-reconcile';
import { bindNativeAccountKeys } from '../accounting/native-account-keys';
import { reconcileNativeDefinitions } from '../auth/native-definition-reconciliation';
import { reconcileNativeIdentities } from '../auth/native-identity-reconciliation';
import { importNativeIdentity } from '../auth/native-identity-import';
import { importNativeDefinitions } from '../auth/native-definition-import';
import { reconcileNativePermissions } from '../auth/native-permission-reconciliation';
import { importNativePermissions } from '../auth/native-permission-import';
import { openNativeIdentity, sealNativeIdentityReceipt } from './native-identity-seal';

export const NATIVE_IDENTITY_IMPORT_PATH='/v1/native/identity/import';
export type NativeIdentityPolicy={proof:string;workspaceId:string;secret:string};

/** Only the private endpoint's bounded encrypted framing may pass quarantine.
 * This is NOT authentication: the handler MUST verify the transcript MAC and
 * decrypt before parsing/importing identities. All other routes stay blocked.
 */
export function nativeIdentityFrameAllowed(request:FastifyRequest,policy:NativeIdentityPolicy):boolean {
  const ip=request.raw.socket.remoteAddress;
  return request.method==='POST'&&request.url===NATIVE_IDENTITY_IMPORT_PATH&&
    request.headers.origin===undefined&&request.headers['sec-fetch-site']===undefined&&
    request.headers['x-alaber-private-import']==='sealed-v1'&&
    ['127.0.0.1','::ffff:127.0.0.1'].includes(ip??'')&&
    /^[a-f0-9]{64}$/.test(policy.secret)&&/^[a-f0-9]{64}$/.test(policy.proof)&&
    /^[a-f0-9]{64}$/.test(policy.workspaceId);
}

export function installNativeIdentityRoute(server:FastifyInstance,db:DatabaseSync,policy:NativeIdentityPolicy) {
  server.post(NATIVE_IDENTITY_IMPORT_PATH,{bodyLimit:1024*1024},async(request,reply)=>{
    reply.header('Cache-Control','no-store');
    if(!nativeIdentityFrameAllowed(request,policy))return reply.code(423).send({code:'embedded_authority_binding_required'});
    let body:unknown;
    try {body=openNativeIdentity(request.body,policy);}
    catch {return reply.code(423).send({code:'embedded_authority_binding_required'});}
    try {
      const protocol=(body as {protocol?:unknown}|null)?.protocol;
      const result=typeof protocol==='string'&&['status','chunk','review1','review2','review-page','prepare','commit'].some(phase=>protocol===`native-company-settings-${phase}-v1`)?reconcileNativeCompanySettings(db,body,policy.workspaceId,policy.secret)
        :typeof protocol==='string'&&['native-company-policy-review1-v1','native-company-policy-review2-v1','native-company-policy-review-page-v1','native-company-policy-prepare-v1','native-company-policy-commit-v1'].includes(protocol)?reconcileNativeCompanyPolicy(db,body,policy.workspaceId,policy.secret)
        :typeof protocol==='string'&&['native-account-keys-review1-v1','native-account-keys-review2-v1','native-account-keys-review-page-v1','native-account-keys-prepare-v1','native-account-keys-approval2-v1'].includes(protocol) ?bindNativeAccountKeys(db,body,policy.workspaceId,policy.secret)
        :typeof protocol==='string'&&['native-definition-reconcile-status-v1','native-definition-reconcile-chunk-v1','native-definition-reconcile-preview-v1','native-definition-reconcile-review-v1','native-definition-reconcile-commit-v1'].includes(protocol) ?reconcileNativeDefinitions(db,body,policy.workspaceId,policy.secret)
        :protocol==='native-identity-reconcile-preview-v1'||protocol==='native-identity-reconcile-commit-v1' ?reconcileNativeIdentities(db,body,policy.workspaceId,policy.secret)
        :protocol==='native-permission-reconcile-preview-v1'||protocol==='native-permission-reconcile-commit-v1' ?reconcileNativePermissions(db,body,policy.workspaceId,policy.secret)
        :protocol==='native-permission-import-v1' ? importNativePermissions(db,body,policy.workspaceId)
        :protocol==='native-definition-chunk-v1'||protocol==='native-definition-commit-v1'||protocol==='native-definition-status-v1'
        ?importNativeDefinitions(db,body,policy.workspaceId):importNativeIdentity(db,body,policy.workspaceId);
      return sealNativeIdentityReceipt(result,policy);
    }
    catch(error) {
      const status=error instanceof HttpException?error.getStatus():409;
      return reply.code(status).send({code:'native_identity_import_rejected',authority_activated:false});
    }
  });
}
