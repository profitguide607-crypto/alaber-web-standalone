import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { DatabaseService } from '../database.service';
import { parsePublicHttpsUrl, requestPublicHttps } from '../security/egress-policy';

const MAX_CONNECTOR_REQUEST_BYTES = 1_048_576;
const MAX_CONNECTOR_RESPONSE_BYTES = 64 * 1024;
const CONNECTOR_TIMEOUT_MS = 10_000;

export function safeConnectorErrorCode(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  const status = /^http_(\d{3})$/.exec(message.trim());
  if (status) return `http_${status[1]}`;
  if (/timeout|timed out|deadline exceeded/i.test(message)) return 'request_timeout';
  return 'connector_request_failed';
}

@Injectable()
export class ConnectorService {
  constructor(private readonly store: DatabaseService) {}
  private get db() { return this.store.database; }
  status() {
    const enabled = process.env.EXTERNAL_CONNECTOR_ENABLED === 'true';
    const baseUrl = process.env.EXTERNAL_CONNECTOR_BASE_URL?.trim() ?? '';
    const apiKey = process.env.EXTERNAL_CONNECTOR_API_KEY?.trim() ?? '';
    let validBase = false;
    try { this.connectorBase(); validBase = true; } catch { /* an incomplete egress policy is not a configured connector */ }
    const configured = enabled && validBase && Boolean(apiKey);
    return { enabled, configured, verified: false, operational: false,
      connectorType: process.env.EXTERNAL_CONNECTOR_TYPE ?? 'unselected', policyVersion: process.env.EXTERNAL_CONNECTOR_POLICY_VERSION ?? 'unversioned',
      baseUrlConfigured: Boolean(baseUrl), apiKeyConfigured: Boolean(apiKey),
      maxAttempts: this.maxAttempts() };
  }
  plan(operation: string, idempotencyKey: string, payloadJson?: string) {
    this.validateInput(operation, idempotencyKey, payloadJson);
    const fingerprint = this.fingerprint(operation, payloadJson ?? '{}');
    const existing = this.db.prepare('SELECT id,status,request_fingerprint FROM connector_sync_runs WHERE connector_type=? AND idempotency_key=?')
      .get(this.type(), idempotencyKey) as { id: string; status: string; request_fingerprint: string } | undefined;
    if (existing) {
      if (existing.request_fingerprint !== fingerprint) throw new ConflictException('Connector idempotency key reused with different payload');
      return { runId: existing.id, status: existing.status, repeated: true, fingerprint };
    }
    const id = randomUUID();
    this.db.prepare(`INSERT INTO connector_sync_runs(id,connector_type,operation,policy_version,status,idempotency_key,request_fingerprint)
      VALUES(?,?,?,?,?,?,?)`).run(id, this.type(), operation, this.policy(), 'planned', idempotencyKey, fingerprint);
    return { runId: id, status: 'planned', repeated: false, fingerprint, connector: this.status() };
  }
  async execute(operation: string, idempotencyKey: string, payloadJson = '{}', attempts = this.maxAttempts()) {
    this.validateAttempts(attempts);
    this.validateInput(operation, idempotencyKey, payloadJson);
    const plan = this.plan(operation, idempotencyKey, payloadJson);
    if (plan.repeated && plan.status === 'succeeded') return plan;
    const config = this.status();
    if (!config.enabled || !config.configured) throw new ServiceUnavailableException('External connector is not enabled and configured');
    let lastError = 'unknown_error';
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      this.db.prepare("UPDATE connector_sync_runs SET status='running' WHERE id=?").run(plan.runId);
      try {
        const base = this.connectorBase();
        const basePath = `${base.origin}${base.pathname.replace(/\/*$/, '/')}`;
        const endpoint = new URL(operation.replace(/^\/+/, ''), basePath);
        const response = await requestPublicHttps(endpoint, {
          method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.EXTERNAL_CONNECTOR_API_KEY?.trim()}` },
          body: payloadJson, timeoutMs: CONNECTOR_TIMEOUT_MS, maxRequestBytes: MAX_CONNECTOR_REQUEST_BYTES,
          maxResponseBytes: MAX_CONNECTOR_RESPONSE_BYTES,
          allowedHosts: process.env.EXTERNAL_CONNECTOR_ALLOWED_HOSTS, requireAllowlist: true,
        });
        if (response.statusCode < 200 || response.statusCode >= 300) throw new Error(`http_${response.statusCode}`);
        this.db.prepare("UPDATE connector_sync_runs SET status='succeeded',response_code=?,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
          .run(response.statusCode, plan.runId);
        return { ...plan, status: 'succeeded', responseCode: response.statusCode, attempts: attempt };
      } catch (error) {
        lastError = safeConnectorErrorCode(error);
        if (attempt < attempts) await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
      }
    }
    this.db.prepare("UPDATE connector_sync_runs SET status='retryable',error_code=?,finished_at=strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id=?")
      .run(lastError, plan.runId);
    throw new ServiceUnavailableException(`External connector failed after ${attempts} attempts`);
  }
  private connectorBase() {
    const url = parsePublicHttpsUrl(process.env.EXTERNAL_CONNECTOR_BASE_URL?.trim() ?? '', {
      allowedHosts: process.env.EXTERNAL_CONNECTOR_ALLOWED_HOSTS, requireAllowlist: true,
    });
    if (url.search) throw new Error('Connector base URL must not include a query');
    return url;
  }
  private validateInput(operation: string, idempotencyKey: string, payloadJson?: string) {
    const segments = operation.split('/');
    if (!/^[a-zA-Z0-9._/-]{1,100}$/.test(operation)
      || segments.some((segment) => !segment || segment === '.' || segment === '..')) {
      throw new BadRequestException('Connector operation is invalid');
    }
    if (!/^[a-zA-Z0-9._:-]{16,128}$/.test(idempotencyKey)) throw new BadRequestException('Connector idempotency key is invalid');
    if (payloadJson !== undefined) {
      if (Buffer.byteLength(payloadJson, 'utf8') > MAX_CONNECTOR_REQUEST_BYTES) {
        throw new BadRequestException('Connector payload is too large');
      }
      try { JSON.parse(payloadJson); } catch { throw new BadRequestException('Connector payload must be valid JSON'); }
    }
  }
  private validateAttempts(attempts: number) {
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 5) {
      throw new BadRequestException('Connector attempts must be an integer from 1 to 5');
    }
  }
  private fingerprint(operation: string, payload: string) { return createHash('sha256').update(`${operation}:${payload}`).digest('hex'); }
  private type() { return process.env.EXTERNAL_CONNECTOR_TYPE?.trim() || 'unselected'; }
  private policy() { return process.env.EXTERNAL_CONNECTOR_POLICY_VERSION?.trim() || 'unversioned'; }
  private maxAttempts() { const value = Number(process.env.EXTERNAL_CONNECTOR_MAX_ATTEMPTS ?? 3); return Number.isInteger(value) && value >= 1 && value <= 5 ? value : 3; }
}
