const DEFAULT_BODY_LIMIT = 1024 * 1024;
const LOCAL_ORIGINS = ['http://localhost:3000', 'http://localhost:5173'];

export function getHttpSecurityConfig(env: NodeJS.ProcessEnv) {
  const origins = [...new Set((env.CORS_ORIGINS ?? '').split(',').map((value) => value.trim()).filter(Boolean).map((value) => {
    let url: URL;
    try { url = new URL(value); } catch { throw new Error('CORS_ORIGINS requires explicit HTTP(S) origins'); }
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
        url.search || url.hash || url.pathname !== '/' || url.hostname.includes('*')) {
      throw new Error('CORS_ORIGINS must not contain credentials, wildcards, paths, query or fragments');
    }
    const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if (env.NODE_ENV === 'production' && url.protocol !== 'https:' && !loopback) {
      throw new Error('CORS_ORIGINS requires HTTPS outside loopback in production');
    }
    return url.origin;
  }))];
  if (env.NODE_ENV === 'production' && origins.length === 0) {
    throw new Error('CORS_ORIGINS must be configured in production');
  }
  return {
    bodyLimit: DEFAULT_BODY_LIMIT,
    cors: {
      origin: origins.length ? origins : LOCAL_ORIGINS,
      credentials: false,
      exposedHeaders:['X-Cart-Revision'],
    },
  };
}

/**
 * Binding on 0.0.0.0 everywhere is only correct inside a container network.
 * In development the server has no reason to accept traffic from other hosts on
 * the LAN, so it binds loopback unless production (or an explicit HOST) says
 * otherwise. This removes the "wide open dev box" finding from the audit.
 */
export function getListenHost(env: NodeJS.ProcessEnv): string {
  if (env.HOST && env.HOST.trim().length > 0) return env.HOST.trim();
  return env.NODE_ENV === 'production' ? '0.0.0.0' : '127.0.0.1';
}
