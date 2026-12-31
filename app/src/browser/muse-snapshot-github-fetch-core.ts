import { IpcMain, net, safeStorage, session } from 'electron';

export const MUSE_SNAPSHOT_GITHUB_FETCH_CHANNEL = 'muse-workbench:snapshot-github-fetch';
export const MUSE_SNAPSHOT_GITHUB_PAT_KEY = 'muse-workbench-github-read-only-pat';

const API_ORIGIN = 'https://api.github.com';
const SAFE_NETWORK_CODES = new Set([
  'ENOTFOUND',
  'EAI_AGAIN',
  'ECONNRESET',
  'ECONNREFUSED',
  'ECONNABORTED',
  'ETIMEDOUT',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ERR_NETWORK',
  'ERR_INTERNET_DISCONNECTED',
  'ERR_NAME_NOT_RESOLVED',
  'ERR_PROXY_CONNECTION_FAILED',
  'ERR_TUNNEL_CONNECTION_FAILED',
  'ERR_CONNECTION_RESET',
  'ERR_CONNECTION_TIMED_OUT',
  'ERR_CONNECTION_REFUSED',
  'ERR_CERT_AUTHORITY_INVALID',
  'ERR_CERT_DATE_INVALID',
  'ERR_CERT_COMMON_NAME_INVALID',
  'ERR_SSL_PROTOCOL_ERROR',
  'ERR_HTTP2_PROTOCOL_ERROR',
  'CERT_HAS_EXPIRED',
  'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
  'SELF_SIGNED_CERT_IN_CHAIN',
]);

export interface SnapshotFetchConfig {
  get(key: string): unknown;
  onDidChange(key: string, callback: () => void): void;
}

interface FetchRequest {
  url: string;
  etag?: string | null;
}

interface CredentialDecryptor {
  decryptStringAsync(buffer: Buffer): Promise<{ result: string }>;
  decryptString(buffer: Buffer): string;
  encryptStringAsync(plaintext: string): Promise<Buffer>;
  isAsyncEncryptionAvailable(): Promise<boolean>;
}

type RegisterHandler = (
  ipcMain: IpcMain,
  channel: string,
  handler: (event: unknown, request: FetchRequest) => Promise<unknown>
) => void;

/** Electron config persists Buffers through JSON as { type: 'Buffer', data: [...] }. */
export function storedCredentialBuffer(value: unknown): Buffer | null {
  if (Buffer.isBuffer(value)) return Buffer.from(value);
  if (typeof value === 'string') return Buffer.from(value, 'utf8');
  if (!value || typeof value !== 'object') return null;
  const serialized = value as { type?: unknown; data?: unknown };
  if (
    serialized.type !== 'Buffer' ||
    !Array.isArray(serialized.data) ||
    serialized.data.some(
      (item) => !Number.isInteger(item) || (item as number) < 0 || (item as number) > 255
    )
  ) {
    return null;
  }
  return Buffer.from(serialized.data as number[]);
}

export async function decryptStoredCredentialText(
  buffer: Buffer,
  storage: CredentialDecryptor = safeStorage
): Promise<string> {
  try {
    const decrypted = await storage.decryptStringAsync(buffer);
    return decrypted.result;
  } catch {
    // Match KeyManager's legacy fallback for credentials written by older Mailspring builds.
    return storage.decryptString(buffer);
  }
}

function parseCredentialMap(value: string) {
  const parsed = JSON.parse(value) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('credential-store-invalid');
  }
  return parsed as Record<string, unknown>;
}

/** Encrypts the same JSON credential map format used by KeyManager/AppEnv.config. */
export async function encryptCredentialMapUpdate(
  currentValue: unknown,
  key: string,
  value: string,
  storage: CredentialDecryptor = safeStorage
): Promise<Buffer> {
  if (!(await storage.isAsyncEncryptionAvailable())) throw new Error('secure-storage-unavailable');
  const current = storedCredentialBuffer(currentValue);
  let credentials: Record<string, unknown> = {};
  if (current?.length) {
    credentials = parseCredentialMap(await decryptStoredCredentialText(current, storage));
  }
  credentials[key] = value;
  const encrypted = await storage.encryptStringAsync(JSON.stringify(credentials));
  if (process.platform === 'linux' && encrypted.subarray(0, 3).toString() === 'v10') {
    throw new Error('secure-storage-unavailable');
  }
  return encrypted;
}

function errorCode(error: unknown) {
  const value = error as { code?: unknown; cause?: { code?: unknown }; message?: unknown } | null;
  const candidates = [value?.cause?.code, value?.code];
  const known = candidates.find(
    (candidate): candidate is string =>
      typeof candidate === 'string' && SAFE_NETWORK_CODES.has(candidate)
  );
  if (known) return known;
  const netError = /\bnet::(ERR_[A-Z0-9_]+)\b/.exec(String(value?.message || ''))?.[1];
  return netError && SAFE_NETWORK_CODES.has(netError) ? netError : null;
}

function createPatReader(config: SnapshotFetchConfig) {
  let cachedBlob: string | null = null;
  let cachedToken: string | null = null;
  let cached = false;
  config.onDidChange('credentials', () => {
    cachedBlob = null;
    cachedToken = null;
    cached = false;
  });

  return async () => {
    const buffer = storedCredentialBuffer(config.get('credentials'));
    if (!buffer?.length) return null;
    const blob = buffer.toString('utf8');
    if (cached && blob === cachedBlob) return cachedToken;
    const credentials = parseCredentialMap(await decryptStoredCredentialText(buffer));
    const token = credentials[MUSE_SNAPSHOT_GITHUB_PAT_KEY];
    cachedBlob = blob;
    cachedToken = typeof token === 'string' && token ? token : null;
    cached = true;
    return cachedToken;
  };
}

function validateUrl(value: unknown) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (
      url.origin !== API_ORIGIN ||
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      !url.pathname.startsWith('/repos/')
    ) {
      return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

/** Registers the same secure IPC and Electron net.fetch path used by Muse Workbench. */
export function registerSnapshotGitHubFetchHandler(
  ipcMain: IpcMain,
  config: SnapshotFetchConfig,
  registerHandler: RegisterHandler
) {
  const readPat = createPatReader(config);
  let systemProxyConfigured: Promise<void> | null = null;

  registerHandler(ipcMain, MUSE_SNAPSHOT_GITHUB_FETCH_CHANNEL, async (_event, request) => {
    const url = validateUrl(request?.url);
    if (!url) return { error: 'invalid-github-api-url' };

    let token: string | null;
    try {
      if (!(await safeStorage.isAsyncEncryptionAvailable())) {
        return { error: 'secure-storage-unavailable' };
      }
      token = await readPat();
    } catch {
      return { error: 'secure-storage-read-failed' };
    }
    if (!token) return { error: 'saved-pat-missing' };
    if (
      Array.from(token).some((character) => {
        const code = character.charCodeAt(0);
        return code <= 31 || code === 127;
      })
    ) {
      return { error: 'saved-pat-header-invalid' };
    }

    try {
      systemProxyConfigured ||= session.defaultSession.setProxy({ mode: 'system' });
      await systemProxyConfigured;
      await session.defaultSession.forceReloadProxyConfig();
    } catch {
      return { error: 'system-proxy-configuration-failed' };
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'X-GitHub-Api-Version': '2022-11-28',
      };
      if (typeof request.etag === 'string' && request.etag) headers['If-None-Match'] = request.etag;

      const response = await net.fetch(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      const safeHeaders: Record<string, string> = {};
      for (const name of ['etag', 'retry-after', 'x-ratelimit-remaining', 'x-ratelimit-reset']) {
        const header = response.headers.get(name);
        if (header != null) safeHeaders[name] = header;
      }
      // Error response bodies are unnecessary for status classification and never cross IPC.
      const body = response.ok ? await response.text() : '';
      return { status: response.status, headers: safeHeaders, body };
    } catch (error) {
      return {
        error: controller.signal.aborted ? 'request-timeout' : 'network-request-failed',
        errorCode: errorCode(error),
      };
    } finally {
      clearTimeout(timeout);
    }
  });
}
