import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { DatabaseSync } from 'node:sqlite';
import { installNativeIdentityRoute, nativeIdentityFrameAllowed, NATIVE_IDENTITY_IMPORT_PATH } from './native-identity-route';

/** A native process may boot schema, but must not become an empty substitute
 * authority for the existing Flutter workspace. No LAN/public bypass. */
export function installNativeHostQuarantine(server: FastifyInstance, db?: DatabaseSync) {
  if (process.env.EMBEDDED_HOST !== 'true') return;
  if (!/^[a-f0-9]{64}$/.test(process.env.HOST_LAUNCH_PROOF ?? '') ||
      process.env.HOST !== '127.0.0.1' ||
      process.env.REQUIRE_PAIRED_DEVICES !== 'true') {
    throw new Error('embedded_host_private_bootstrap_required');
  }
  const policy={proof:process.env.HOST_LAUNCH_PROOF!,workspaceId:process.env.HOST_WORKSPACE_ID??'',secret:process.env.HOST_PRIVATE_LAUNCH_SECRET??''};
  const importing=!!db && /^[a-f0-9]{64}$/.test(policy.workspaceId) &&
    /^[a-f0-9]{64}$/.test(policy.secret) &&
    createHash('sha256').update(policy.secret).digest('hex')===policy.proof;
  if(importing)installNativeIdentityRoute(server,db!,policy);
  server.addHook('onRequest', async (request, reply) => {
    if(importing && request.url===NATIVE_IDENTITY_IMPORT_PATH && nativeIdentityFrameAllowed(request,policy))return;
    const path = request.url.split('?')[0];
    if (path !== '/v1/health') {
      await reply.code(423).send({
        statusCode: 423,
        code: 'embedded_authority_binding_required',
        message: 'Existing workspace identity and data acceptance is required',
      });
    }
  });
}
