import { lookup as dnsLookup } from 'node:dns/promises';
import type { ClientRequest, IncomingHttpHeaders, IncomingMessage } from 'node:http';
import { request as httpsRequest, type RequestOptions } from 'node:https';
import { BlockList, isIP } from 'node:net';

export type EgressFailure =
  | 'invalid_url'
  | 'https_required'
  | 'credentials_not_allowed'
  | 'fragment_not_allowed'
  | 'private_address'
  | 'invalid_hostname'
  | 'allowlist_required'
  | 'host_not_allowed'
  | 'dns_failed'
  | 'timeout'
  | 'request_too_large'
  | 'response_too_large'
  | 'invalid_request';

export class EgressPolicyError extends Error {
  constructor(readonly reason: EgressFailure, message: string) {
    super(message);
    this.name = 'EgressPolicyError';
  }
}

export type AddressRecord = { address: string; family: number };
export type Resolver = (hostname: string) => Promise<AddressRecord[]>;
export type EgressResponse = {
  statusCode: number;
  headers: IncomingHttpHeaders;
  body: Buffer;
};
export type EgressOptions = {
  method?: string;
  headers?: Record<string, string>;
  body?: string | Buffer;
  timeoutMs?: number;
  dnsTimeoutMs?: number;
  maxRequestBytes?: number;
  maxResponseBytes?: number;
  allowedHosts?: string | readonly string[];
  requireAllowlist?: boolean;
};
export type EgressRuntime = {
  resolve?: Resolver;
  request?: (options: RequestOptions, callback: (response: IncomingMessage) => void) => ClientRequest;
};

const blockedIpv4 = new BlockList();
for (const [subnet, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) blockedIpv4.addSubnet(subnet, prefix, 'ipv4');

const globalIpv6 = new BlockList();
globalIpv6.addSubnet('2000::', 3, 'ipv6');
const blockedIpv6 = new BlockList();
for (const [subnet, prefix] of [
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
] as const) blockedIpv6.addSubnet(subnet, prefix, 'ipv6');

const defaultResolver: Resolver = (hostname) => dnsLookup(hostname, { all: true, verbatim: true });
const normalizeHostname = (hostname: string) => hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blockedIpv4.check(address, 'ipv4');
  if (family === 6) return globalIpv6.check(address, 'ipv6') && !blockedIpv6.check(address, 'ipv6');
  return false;
}

export function parseHostAllowlist(value?: string | readonly string[]): ReadonlySet<string> {
  const entries: readonly string[] = typeof value === 'string' ? value.split(',') : value ?? [];
  return new Set(entries.map((item) => normalizeHostname(item.trim())).filter(Boolean));
}

export function parsePublicHttpsUrl(
  input: string | URL,
  options: Pick<EgressOptions, 'allowedHosts' | 'requireAllowlist'> & { maxLength?: number } = {},
): URL {
  const raw = input instanceof URL ? input.href : input;
  if (raw.length > (options.maxLength ?? 2048)) throw new EgressPolicyError('invalid_url', 'Outbound URL is too long');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new EgressPolicyError('invalid_url', 'Outbound URL is invalid');
  }
  if (url.protocol !== 'https:') throw new EgressPolicyError('https_required', 'Outbound URL must use HTTPS');
  if (url.username || url.password) throw new EgressPolicyError('credentials_not_allowed', 'Outbound URL credentials are not allowed');
  if (url.hash) throw new EgressPolicyError('fragment_not_allowed', 'Outbound URL fragments are not allowed');

  const hostname = normalizeHostname(url.hostname);
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local')) {
    throw new EgressPolicyError('private_address', 'Outbound URL uses a local hostname');
  }
  const family = isIP(hostname);
  if (family && !isPublicAddress(hostname)) throw new EgressPolicyError('private_address', 'Outbound URL uses a private or special-use address');

  const allowed = parseHostAllowlist(options.allowedHosts);
  if (options.requireAllowlist && allowed.size === 0) throw new EgressPolicyError('allowlist_required', 'An outbound host allowlist is required');
  if (allowed.size && !allowed.has(hostname)) throw new EgressPolicyError('host_not_allowed', 'Outbound URL host is not allowlisted');
  return url;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return Promise.reject(new EgressPolicyError('timeout', 'Outbound DNS lookup timed out'));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new EgressPolicyError('timeout', 'Outbound DNS lookup timed out')), timeoutMs);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

export async function resolvePublicAddress(
  hostnameInput: string,
  resolver: Resolver = defaultResolver,
  timeoutMs = 3000,
): Promise<AddressRecord> {
  const hostname = normalizeHostname(hostnameInput);
  const literalFamily = isIP(hostname);
  if (literalFamily) {
    if (!isPublicAddress(hostname)) throw new EgressPolicyError('private_address', 'Outbound URL uses a private or special-use address');
    return { address: hostname, family: literalFamily };
  }
  let addresses: AddressRecord[];
  try {
    addresses = await withTimeout(resolver(hostname), timeoutMs);
  } catch (error) {
    if (error instanceof EgressPolicyError) throw error;
    throw new EgressPolicyError('dns_failed', 'Outbound hostname could not be resolved safely');
  }
  if (!addresses.length) throw new EgressPolicyError('dns_failed', 'Outbound hostname returned no addresses');
  if (addresses.some(({ address }) => !isPublicAddress(address))) {
    throw new EgressPolicyError('private_address', 'Outbound hostname resolves to a private or special-use address');
  }
  const selected = addresses.find(({ address }) => isIP(address) === 4) ?? addresses[0];
  const family = isIP(selected.address);
  if (!family) throw new EgressPolicyError('dns_failed', 'Outbound hostname returned an invalid address');
  return { address: selected.address, family };
}

export function createPinnedLookup(address: string): NonNullable<RequestOptions['lookup']> {
  const family = isIP(address);
  if (!family || !isPublicAddress(address)) throw new EgressPolicyError('private_address', 'Pinned outbound address is not public');
  const pinned = ((_: string, options: unknown, callback: unknown) => {
    const done = (typeof options === 'function' ? options : callback) as (
      error: NodeJS.ErrnoException | null,
      address: string | AddressRecord[],
      family?: number,
    ) => void;
    if (typeof done !== 'function') throw new EgressPolicyError('invalid_request', 'Pinned DNS callback is missing');
    const all = typeof options === 'object' && options !== null && 'all' in options && Boolean((options as { all?: boolean }).all);
    if (all) done(null, [{ address, family }]);
    else done(null, address, family);
  }) as NonNullable<RequestOptions['lookup']>;
  return pinned;
}

export async function requestPublicHttps(
  input: string | URL,
  options: EgressOptions = {},
  runtime: EgressRuntime = {},
): Promise<EgressResponse> {
  const url = parsePublicHttpsUrl(input, options);
  const timeoutMs = options.timeoutMs ?? 10000;
  const deadline = Date.now() + timeoutMs;
  const method = options.method ?? 'GET';
  if (!/^(GET|HEAD|POST|PUT|PATCH|DELETE|OPTIONS)$/.test(method)) throw new EgressPolicyError('invalid_request', 'Outbound HTTP method is invalid');
  if (Object.keys(options.headers ?? {}).some((name) => name.toLowerCase() === 'host')) {
    throw new EgressPolicyError('invalid_request', 'A custom Host header is not allowed');
  }
  const body = options.body === undefined ? undefined : Buffer.isBuffer(options.body) ? options.body : Buffer.from(options.body);
  const maxRequestBytes = options.maxRequestBytes ?? 1_048_576;
  const maxResponseBytes = options.maxResponseBytes ?? 1_048_576;
  if (!Number.isSafeInteger(maxRequestBytes) || maxRequestBytes < 0 || !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 0) {
    throw new EgressPolicyError('invalid_request', 'Outbound byte limits are invalid');
  }
  if (body && body.length > maxRequestBytes) throw new EgressPolicyError('request_too_large', 'Outbound request body exceeds the configured limit');

  const hostname = normalizeHostname(url.hostname);
  const pinned = await resolvePublicAddress(hostname, runtime.resolve ?? defaultResolver, Math.min(options.dnsTimeoutMs ?? 3000, timeoutMs));
  const remainingMs = deadline - Date.now();
  if (remainingMs <= 0) throw new EgressPolicyError('timeout', 'Outbound request timed out');
  const openRequest = runtime.request ?? ((requestOptions, callback) => httpsRequest(requestOptions, callback));
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    let receivedResponse = false;
    const request = openRequest({
      protocol: 'https:',
      hostname,
      port: url.port ? Number(url.port) : 443,
      path: `${url.pathname}${url.search}`,
      method,
      headers: options.headers,
      servername: isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: true,
      agent: false,
      lookup: createPinnedLookup(pinned.address),
      signal: AbortSignal.timeout(remainingMs),
    }, (incoming) => {
      receivedResponse = true;
      resolve(incoming);
    });
    request.once('error', (error) => { if (!receivedResponse) reject(error); });
    if (body) request.write(body);
    request.end();
  });

  const chunks: Buffer[] = [];
  let responseBytes = 0;
  for await (const chunk of response) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    responseBytes += bytes.length;
    if (responseBytes > maxResponseBytes) {
      response.destroy();
      throw new EgressPolicyError('response_too_large', 'Outbound response body exceeds the configured limit');
    }
    chunks.push(bytes);
  }
  return { statusCode: response.statusCode ?? 0, headers: response.headers, body: Buffer.concat(chunks) };
}

export function parseJsonResponse<T = unknown>(response: EgressResponse): T {
  try {
    return JSON.parse(response.body.toString('utf8')) as T;
  } catch {
    throw new EgressPolicyError('invalid_request', 'Outbound provider returned invalid JSON');
  }
}
