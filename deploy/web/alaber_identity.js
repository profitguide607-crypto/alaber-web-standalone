/* Local-account WebAuthn transport only. No network, password or private-key export. */
(() => {
  'use strict';
  const prefix = 'alaber.identity.webauthn.v1.';
  const bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
  const b64 = b => btoa(String.fromCharCode(...new Uint8Array(b)));
  const safeId = id => { if (!/^[a-f0-9]{64}$/.test(id)) throw Error('identity_key_invalid'); };
  function available() {
    if (!window.isSecureContext || location.protocol !== 'https:' || window.top !== window ||
        !window.PublicKeyCredential || !navigator.credentials) throw Error('webauthn_secure_context_required');
  }
  function read(id) {
    safeId(id); available();
    const record = JSON.parse(localStorage.getItem(prefix + id) || 'null');
    if (!record || record.origin !== location.origin || record.keyId !== id ||
        typeof record.credentialId !== 'string' || record.credentialId.length > 2048 ||
        typeof record.publicKey !== 'string') throw Error('webauthn_local_key_missing');
    return record;
  }
  async function create(id) {
    safeId(id); available();
    if (localStorage.getItem(prefix + id)) throw Error('webauthn_key_exists');
    const challenge = crypto.getRandomValues(new Uint8Array(32));
    const user = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id));
    const credential = await navigator.credentials.create({publicKey: {
      rp: {name:'Yemen fast', id:location.hostname},
      user: {id:user, name:'local-' + id.slice(0,12), displayName:'Yemen fast local account'},
      challenge, pubKeyCredParams:[{type:'public-key',alg:-7}],
      authenticatorSelection:{userVerification:'required',residentKey:'discouraged'},
      attestation:'none', timeout:120000
    }});
    if (!credential || credential.type !== 'public-key' ||
        typeof credential.response.getPublicKey !== 'function' ||
        credential.response.getPublicKeyAlgorithm() !== -7) throw Error('webauthn_es256_required');
    const publicKey = credential.response.getPublicKey();
    if (!publicKey || publicKey.byteLength !== 91) throw Error('webauthn_public_key_invalid');
    const record = {keyId:id,origin:location.origin,credentialId:b64(credential.rawId),publicKey:b64(publicKey)};
    localStorage.setItem(prefix + id, JSON.stringify(record));
    if (localStorage.getItem(prefix + id) !== JSON.stringify(record)) throw Error('webauthn_storage_failed');
    return JSON.stringify(record);
  }
  async function sign(id, publicKey, message) {
    const record = read(id);
    if (record.publicKey !== publicKey || typeof message !== 'string' || message.length > 2048) throw Error('webauthn_key_mismatch');
    const c = JSON.parse(message);
    if (c.protocol !== 'device-identity-challenge-v1' || c.key_id !== id ||
        !/^local-account:[a-f0-9]{64}$/.test(c.account) ||
        !['enroll','login','revoke','recover','rotate_recovery'].includes(c.action) ||
        !Number.isSafeInteger(c.revision) || c.revision < 1 ||
        !/^[a-f0-9]{64}$/.test(c.nonce) || !Number.isSafeInteger(c.expires_at) ||
        c.expires_at <= Date.now() || c.expires_at > Date.now()+180000) throw Error('webauthn_challenge_invalid');
    const assertion = await navigator.credentials.get({publicKey:{
      rpId:location.hostname, challenge:new TextEncoder().encode(message),
      allowCredentials:[{type:'public-key',id:bytes(record.credentialId)}],
      userVerification:'required',timeout:120000
    }});
    if (!assertion || assertion.type !== 'public-key' || b64(assertion.rawId) !== record.credentialId) throw Error('webauthn_credential_mismatch');
    const proof = {client:b64(assertion.response.clientDataJSON),
      authenticator:b64(assertion.response.authenticatorData),signature:b64(assertion.response.signature)};
    return 'WA1.' + b64(new TextEncoder().encode(JSON.stringify(proof)));
  }
  function remove(id) {
    safeId(id); available();
    // Revocation in trusted application state denies access; this only removes
    // the public locator. It does not claim to delete the OS/synced passkey.
    localStorage.removeItem(prefix + id);
  }
  window.alaberIdentityWeb = Object.freeze({create,sign,remove});
})();
