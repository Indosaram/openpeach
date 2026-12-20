/**
 * @openpeach/platform — Durable Multi-Tenant Control Plane Store (`bun:sqlite`)
 *
 * Manages tenants (hashed API keys, credit metering, rate limits),
 * Zero-VM static previews, native/real-iPhone build jobs, and
 * AES-256-GCM encrypted per-tenant Apple App Store Connect credentials.
 */

import { Database } from 'bun:sqlite';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type TenantPlan = 'self-hosted' | 'free' | 'pro';
export type PreviewStatus = 'building' | 'ready' | 'failed';
export type NativeBuildMode = 'simulator' | 'device-build' | 'testflight';
export type NativeJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface TenantRecord {
  id: string;
  name: string;
  plan: TenantPlan;
  macSecondsBalance: number;
  rateLimitPerHour: number;
  createdAt: number;
}

export interface PreviewRecord {
  id: string;
  tenantId: string;
  name: string;
  framework: string;
  status: PreviewStatus;
  contentHash: string;
  previewPath: string;
  bundleBytes: number;
  buildMs: number;
  error: string | null;
  createdAt: number;
}

export interface NativeJobRecord {
  id: string;
  tenantId: string;
  previewId: string;
  mode: NativeBuildMode;
  status: NativeJobStatus;
  workerJobId: string | null;
  scheme?: string | null;
  device?: string | null;
  attempts: number;
  maxAttempts: number;
  nextRunAt: number;
  macSecondsUsed: number;
  artifacts: string[];
  error: string | null;
  createdAt: number;
  completedAt: number | null;
}

export interface AppleCredentialsInput {
  issuerId: string;
  keyId: string;
  privateKeyPem: string;
  teamId?: string;
}

export interface AppleCredentialsMeta {
  tenantId: string;
  issuerId: string;
  keyId: string;
  teamId: string | null;
  updatedAt: number;
}

function sha256Hex(input: string): string {
  return createHash('sha256').update(input, 'utf8').digest('hex');
}

function deriveAesKey(masterKey: string): Buffer {
  return createHash('sha256').update(masterKey, 'utf8').digest();
}

export function encryptJson(payload: unknown, masterKey: string): string {
  const key = deriveAesKey(masterKey);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64')}.${tag.toString('base64')}.${encrypted.toString('base64')}`;
}

export function decryptJson<T>(ciphertext: string, masterKey: string): T {
  const parts = ciphertext.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted credential payload');
  }
  const [ivB64, tagB64, dataB64] = parts as [string, string, string];
  const key = deriveAesKey(masterKey);
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivB64, 'base64'));
  decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataB64, 'base64')),
    decipher.final(),
  ]);
  return JSON.parse(decrypted.toString('utf8')) as T;
}

export class PlatformStore {
  private readonly db: Database;
  private readonly masterKey: string;

  constructor(dbPath: string, masterKey: string) {
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    this.masterKey = masterKey;
    this.db.run('PRAGMA journal_mode = WAL;');
    this.db.run('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.run(`
      CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        api_key_hash TEXT NOT NULL UNIQUE,
        plan TEXT NOT NULL,
        mac_seconds_balance INTEGER NOT NULL,
        rate_limit_per_hour INTEGER NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS previews (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        name TEXT NOT NULL,
        framework TEXT NOT NULL,
        status TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        preview_path TEXT NOT NULL,
        bundle_bytes INTEGER NOT NULL DEFAULT 0,
        build_ms INTEGER NOT NULL DEFAULT 0,
        error TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS native_jobs (
        id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        preview_id TEXT NOT NULL,
        mode TEXT NOT NULL,
        status TEXT NOT NULL,
        worker_job_id TEXT,
        scheme TEXT,
        device TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        max_attempts INTEGER NOT NULL DEFAULT 3,
        next_run_at INTEGER NOT NULL DEFAULT 0,
        mac_seconds_used INTEGER NOT NULL DEFAULT 0,
        artifacts_json TEXT NOT NULL DEFAULT '[]',
        error TEXT,
        created_at INTEGER NOT NULL,
        completed_at INTEGER,
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE,
        FOREIGN KEY (preview_id) REFERENCES previews(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS apple_credentials (
        tenant_id TEXT PRIMARY KEY,
        issuer_id TEXT NOT NULL,
        key_id TEXT NOT NULL,
        team_id TEXT,
        encrypted_blob TEXT NOT NULL,
        updated_at INTEGER NOT NULL,
        FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_previews_tenant ON previews(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_jobs_tenant ON native_jobs(tenant_id, created_at DESC);
    `);
  }

  createTenant(opts: {
    id?: string;
    name: string;
    apiKey?: string;
    plan?: TenantPlan;
    macSecondsBalance?: number;
    rateLimitPerHour?: number;
  }): { tenant: TenantRecord; apiKey: string } {
    const id = opts.id ?? `ten_${randomBytes(6).toString('hex')}`;
    const apiKey = opts.apiKey ?? `op_live_${randomBytes(24).toString('hex')}`;
    const plan: TenantPlan = opts.plan ?? 'free';
    const macSecondsBalance =
      opts.macSecondsBalance ?? (plan === 'self-hosted' ? 999_999_999 : plan === 'pro' ? 3600 : 300);
    const rateLimitPerHour = opts.rateLimitPerHour ?? (plan === 'self-hosted' ? 10_000 : 30);
    const createdAt = Date.now();
    const apiKeyHash = sha256Hex(apiKey);

    this.db
      .query(
        `INSERT INTO tenants (id, name, api_key_hash, plan, mac_seconds_balance, rate_limit_per_hour, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, opts.name, apiKeyHash, plan, macSecondsBalance, rateLimitPerHour, createdAt);

    return {
      tenant: { id, name: opts.name, plan, macSecondsBalance, rateLimitPerHour, createdAt },
      apiKey,
    };
  }

  authenticateTenant(rawApiKey: string | undefined): TenantRecord | null {
    const trimmed = rawApiKey?.trim();
    if (!trimmed) return null;
    const candidateHash = sha256Hex(trimmed);
    const row = this.db
      .query(
        `SELECT id, name, api_key_hash, plan, mac_seconds_balance, rate_limit_per_hour, created_at
         FROM tenants WHERE api_key_hash = ?`
      )
      .get(candidateHash) as
      | {
          id: string;
          name: string;
          api_key_hash: string;
          plan: TenantPlan;
          mac_seconds_balance: number;
          rate_limit_per_hour: number;
          created_at: number;
        }
      | null;
    if (!row) return null;
    const a = Buffer.from(row.api_key_hash, 'hex');
    const b = Buffer.from(candidateHash, 'hex');
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return {
      id: row.id,
      name: row.name,
      plan: row.plan,
      macSecondsBalance: row.mac_seconds_balance,
      rateLimitPerHour: row.rate_limit_per_hour,
      createdAt: row.created_at,
    };
  }

  getTenant(tenantId: string): TenantRecord | null {
    const row = this.db
      .query(
        `SELECT id, name, plan, mac_seconds_balance, rate_limit_per_hour, created_at
         FROM tenants WHERE id = ?`
      )
      .get(tenantId) as
      | {
          id: string;
          name: string;
          plan: TenantPlan;
          mac_seconds_balance: number;
          rate_limit_per_hour: number;
          created_at: number;
        }
      | null;
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      plan: row.plan,
      macSecondsBalance: row.mac_seconds_balance,
      rateLimitPerHour: row.rate_limit_per_hour,
      createdAt: row.created_at,
    };
  }

  deductMacSeconds(tenantId: string, seconds: number): number {
    const delta = Math.max(0, Math.ceil(seconds));
    this.db
      .query(
        `UPDATE tenants
         SET mac_seconds_balance = CASE
           WHEN plan = 'self-hosted' THEN mac_seconds_balance
           WHEN mac_seconds_balance - ? < 0 THEN 0
           ELSE mac_seconds_balance - ?
         END
         WHERE id = ?`
      )
      .run(delta, delta, tenantId);
    return this.getTenant(tenantId)?.macSecondsBalance ?? 0;
  }

  countRecentNativeJobs(tenantId: string, windowMs: number): number {
    const since = Date.now() - windowMs;
    const row = this.db
      .query(`SELECT COUNT(*) as cnt FROM native_jobs WHERE tenant_id = ? AND created_at >= ?`)
      .get(tenantId, since) as { cnt: number };
    return row?.cnt ?? 0;
  }

  savePreview(record: PreviewRecord): void {
    this.db
      .query(
        `INSERT OR REPLACE INTO previews
         (id, tenant_id, name, framework, status, content_hash, preview_path, bundle_bytes, build_ms, error, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        record.id,
        record.tenantId,
        record.name,
        record.framework,
        record.status,
        record.contentHash,
        record.previewPath,
        record.bundleBytes,
        record.buildMs,
        record.error,
        record.createdAt
      );
  }

  getPreview(previewId: string): PreviewRecord | null {
    const row = this.db
      .query(
        `SELECT id, tenant_id, name, framework, status, content_hash, preview_path, bundle_bytes, build_ms, error, created_at
         FROM previews WHERE id = ?`
      )
      .get(previewId) as
      | {
          id: string;
          tenant_id: string;
          name: string;
          framework: string;
          status: PreviewStatus;
          content_hash: string;
          preview_path: string;
          bundle_bytes: number;
          build_ms: number;
          error: string | null;
          created_at: number;
        }
      | null;
    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      framework: row.framework,
      status: row.status,
      contentHash: row.content_hash,
      previewPath: row.preview_path,
      bundleBytes: row.bundle_bytes,
      buildMs: row.build_ms,
      error: row.error,
      createdAt: row.created_at,
    };
  }

  listPreviews(tenantId: string): PreviewRecord[] {
    const rows = this.db
      .query(
        `SELECT id, tenant_id, name, framework, status, content_hash, preview_path, bundle_bytes, build_ms, error, created_at
         FROM previews WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`
      )
      .all(tenantId) as Array<{
      id: string;
      tenant_id: string;
      name: string;
      framework: string;
      status: PreviewStatus;
      content_hash: string;
      preview_path: string;
      bundle_bytes: number;
      build_ms: number;
      error: string | null;
      created_at: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      framework: row.framework,
      status: row.status,
      contentHash: row.content_hash,
      previewPath: row.preview_path,
      bundleBytes: row.bundle_bytes,
      buildMs: row.build_ms,
      error: row.error,
      createdAt: row.created_at,
    }));
  }

  saveNativeJob(job: NativeJobRecord): void {
    this.db
      .query(
        `INSERT OR REPLACE INTO native_jobs
         (id, tenant_id, preview_id, mode, status, worker_job_id, scheme, device, attempts, max_attempts, next_run_at, mac_seconds_used, artifacts_json, error, created_at, completed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        job.id,
        job.tenantId,
        job.previewId,
        job.mode,
        job.status,
        job.workerJobId,
        job.scheme ?? null,
        job.device ?? null,
        job.attempts,
        job.maxAttempts,
        job.nextRunAt,
        job.macSecondsUsed,
        JSON.stringify(job.artifacts),
        job.error,
        job.createdAt,
        job.completedAt
      );
  }

  private mapNativeJobRow(row: {
    id: string;
    tenant_id: string;
    preview_id: string;
    mode: NativeBuildMode;
    status: NativeJobStatus;
    worker_job_id: string | null;
    scheme: string | null;
    device: string | null;
    attempts: number;
    max_attempts: number;
    next_run_at: number;
    mac_seconds_used: number;
    artifacts_json: string;
    error: string | null;
    created_at: number;
    completed_at: number | null;
  }): NativeJobRecord {
    return {
      id: row.id,
      tenantId: row.tenant_id,
      previewId: row.preview_id,
      mode: row.mode,
      status: row.status,
      workerJobId: row.worker_job_id,
      scheme: row.scheme,
      device: row.device,
      attempts: row.attempts,
      maxAttempts: row.max_attempts,
      nextRunAt: row.next_run_at,
      macSecondsUsed: row.mac_seconds_used,
      artifacts: JSON.parse(row.artifacts_json) as string[],
      error: row.error,
      createdAt: row.created_at,
      completedAt: row.completed_at,
    };
  }

  getNativeJob(jobId: string): NativeJobRecord | null {
    const row = this.db
      .query(
        `SELECT id, tenant_id, preview_id, mode, status, worker_job_id, scheme, device, attempts, max_attempts, next_run_at, mac_seconds_used, artifacts_json, error, created_at, completed_at
         FROM native_jobs WHERE id = ?`
      )
      .get(jobId) as Parameters<PlatformStore['mapNativeJobRow']>[0] | null;
    if (!row) return null;
    return this.mapNativeJobRow(row);
  }

  listNativeJobs(tenantId: string): NativeJobRecord[] {
    const rows = this.db
      .query(
        `SELECT id, tenant_id, preview_id, mode, status, worker_job_id, scheme, device, attempts, max_attempts, next_run_at, mac_seconds_used, artifacts_json, error, created_at, completed_at
         FROM native_jobs WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100`
      )
      .all(tenantId) as Array<Parameters<PlatformStore['mapNativeJobRow']>[0]>;
    return rows.map((r) => this.mapNativeJobRow(r));
  }

  claimNextQueuedJob(nowMs: number = Date.now()): NativeJobRecord | null {
    const row = this.db
      .query(
        `SELECT id, tenant_id, preview_id, mode, status, worker_job_id, scheme, device, attempts, max_attempts, next_run_at, mac_seconds_used, artifacts_json, error, created_at, completed_at
         FROM native_jobs
         WHERE status = 'queued' AND next_run_at <= ?
         ORDER BY next_run_at ASC, created_at ASC
         LIMIT 1`
      )
      .get(nowMs) as Parameters<PlatformStore['mapNativeJobRow']>[0] | null;
    if (!row) return null;
    const job = this.mapNativeJobRow(row);
    const updated: NativeJobRecord = {
      ...job,
      status: 'running',
      attempts: job.attempts + 1,
    };
    this.saveNativeJob(updated);
    return updated;
  }

  saveAppleCredentials(tenantId: string, creds: AppleCredentialsInput): AppleCredentialsMeta {
    const updatedAt = Date.now();
    const encryptedBlob = encryptJson(creds, this.masterKey);
    this.db
      .query(
        `INSERT OR REPLACE INTO apple_credentials
         (tenant_id, issuer_id, key_id, team_id, encrypted_blob, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(tenantId, creds.issuerId, creds.keyId, creds.teamId ?? null, encryptedBlob, updatedAt);
    return {
      tenantId,
      issuerId: creds.issuerId,
      keyId: creds.keyId,
      teamId: creds.teamId ?? null,
      updatedAt,
    };
  }

  getAppleCredentialsMeta(tenantId: string): AppleCredentialsMeta | null {
    const row = this.db
      .query(
        `SELECT tenant_id, issuer_id, key_id, team_id, updated_at
         FROM apple_credentials WHERE tenant_id = ?`
      )
      .get(tenantId) as
      | {
          tenant_id: string;
          issuer_id: string;
          key_id: string;
          team_id: string | null;
          updated_at: number;
        }
      | null;
    if (!row) return null;
    return {
      tenantId: row.tenant_id,
      issuerId: row.issuer_id,
      keyId: row.key_id,
      teamId: row.team_id,
      updatedAt: row.updated_at,
    };
  }

  decryptAppleCredentials(tenantId: string): AppleCredentialsInput | null {
    const row = this.db
      .query(`SELECT encrypted_blob FROM apple_credentials WHERE tenant_id = ?`)
      .get(tenantId) as { encrypted_blob: string } | null;
    if (!row) return null;
    return decryptJson<AppleCredentialsInput>(row.encrypted_blob, this.masterKey);
  }

  close(): void {
    this.db.close();
  }
}
