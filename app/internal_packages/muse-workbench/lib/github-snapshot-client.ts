import crypto from 'crypto';
import {
  MuseSnapshotFile,
  SnapshotApi,
  SnapshotSyncFault,
  SnapshotSyncSettings,
} from './snapshot-sync';

interface GitHubContentsResponse {
  path?: string;
  sha?: string;
  size?: number;
  encoding?: string;
  content?: string;
}

interface SnapshotHttpResponse {
  status: number;
  headers: Headers;
  json: () => Promise<any>;
}

/**
 * The snapshot store runs in a renderer. This adapter keeps the production GitHub request
 * builder below, but sends the request through Electron's main-process net.fetch so it uses the
 * explicitly refreshed system proxy session. The PAT remains in safeStorage and is read in the
 * main process; this IPC message carries only the URL and optional ETag.
 */
export function createElectronMainGitHubFetcher(): typeof fetch {
  // eslint-disable-next-line global-require
  const { ipcRenderer } = require('electron');
  return async (input, init) => {
    const url =
      typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const etag = new Headers(init?.headers || {}).get('if-none-match');
    const response = await ipcRenderer.invoke('muse-workbench:snapshot-github-fetch', {
      url,
      etag,
    });
    if (response?.error) {
      if (response.error === 'saved-pat-missing') {
        throw new SnapshotSyncFault('authentication', 'read-token-missing');
      }
      if (response.error === 'saved-pat-header-invalid') {
        throw new SnapshotSyncFault('authentication', 'saved-pat-header-invalid');
      }
      if (
        response.error === 'secure-storage-unavailable' ||
        response.error === 'secure-storage-read-failed'
      ) {
        throw new SnapshotSyncFault('authentication', response.error);
      }
      if (response.error === 'request-timeout') {
        throw new SnapshotSyncFault('timeout', 'request-timeout');
      }
      if (response.error === 'system-proxy-configuration-failed') {
        throw new SnapshotSyncFault('network', 'system-proxy-configuration-failed');
      }
      if (response.error === 'invalid-github-api-url') {
        throw new SnapshotSyncFault('corrupt', 'invalid-github-api-url');
      }
      const error = new Error(response.error);
      if (typeof response.errorCode === 'string') (error as any).code = response.errorCode;
      throw error;
    }
    const body = typeof response.body === 'string' ? response.body : '';
    const headers = new Headers(response.headers || {});
    return {
      status: response.status,
      ok: response.status >= 200 && response.status < 300,
      headers,
      text: async () => body,
      json: async () => JSON.parse(body || 'null'),
    } as Response;
  };
}

export class GitHubSnapshotClient implements SnapshotApi {
  private _requestStage(path: string) {
    if (/\/commits\//.test(path)) return 'branch-head';
    if (/\/git\/blobs\//.test(path)) return 'blob';
    const file = path.match(
      /\/contents\/(manifest|directories|customers|projects|mail_links)\.json(?:\?|$)/
    );
    if (file) return file[1].replace(/_/g, '-');
    return 'api';
  }

  private _networkFailureDetail(error: unknown, stage: string) {
    const value = error as { code?: unknown; cause?: { code?: unknown } } | null;
    const candidates = [value?.cause?.code, value?.code];
    const knownCodes = new Set([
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
      'CERT_HAS_EXPIRED',
      'UNABLE_TO_VERIFY_LEAF_SIGNATURE',
      'SELF_SIGNED_CERT_IN_CHAIN',
    ]);
    const code = candidates.find(
      (candidate): candidate is string => typeof candidate === 'string' && knownCodes.has(candidate)
    );
    return code
      ? `network-${code.toLowerCase().replace(/_/g, '-')}-${stage}`
      : `network-fetch-failed-${stage}`;
  }

  constructor(
    private readonly fetcher: typeof fetch = fetch,
    private readonly apiBaseUrl = 'https://api.github.com',
    private readonly timeoutMs = 20000
  ) {}

  async getHead(
    settings: SnapshotSyncSettings,
    token: string,
    etag: string | null = null
  ): Promise<
    { status: 304; etag: string | null } | { status: 200; sha: string; etag: string | null }
  > {
    const response = await this._request(
      `/repos/${this._repoPath(settings)}/commits/${encodeURIComponent(settings.branch)}`,
      token,
      etag
    );
    if (response.status === 304) {
      return { status: 304, etag: response.headers.get('etag') || etag };
    }
    let json: { sha?: string };
    try {
      json = await response.json();
    } catch {
      throw new SnapshotSyncFault('corrupt', 'invalid-commit-response');
    }
    if (typeof json.sha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(json.sha)) {
      throw new SnapshotSyncFault('corrupt', 'invalid-commit-sha');
    }
    return {
      status: 200,
      sha: json.sha.toLowerCase(),
      etag: response.headers.get('etag'),
    };
  }

  async getContent(
    settings: SnapshotSyncSettings,
    commitSha: string,
    filename: MuseSnapshotFile,
    token: string,
    etag: string | null = null
  ): Promise<
    { status: 304; etag: string | null } | { status: 200; etag: string | null; bytes: Buffer }
  > {
    let response: SnapshotHttpResponse;
    try {
      response = await this._request(
        `/repos/${this._repoPath(settings)}/contents/${encodeURIComponent(filename)}?ref=${encodeURIComponent(commitSha)}`,
        token,
        etag
      );
    } catch (error) {
      if (error instanceof SnapshotSyncFault && error.code === 'api-not-found') {
        throw new SnapshotSyncFault('corrupt', 'snapshot-file-not-found');
      }
      throw error;
    }
    if (response.status === 304) return { status: 304, etag: response.headers.get('etag') };

    let content: GitHubContentsResponse;
    try {
      content = await response.json();
    } catch {
      throw new SnapshotSyncFault('corrupt', 'invalid-content-response');
    }
    if (content.path !== filename) throw new SnapshotSyncFault('corrupt', 'snapshot-path-mismatch');
    if (content.encoding === 'base64' && typeof content.content === 'string') {
      const encoded = content.content.replace(/\s/g, '');
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.toString('base64') !== encoded) {
        throw new SnapshotSyncFault('corrupt', 'invalid-content-encoding');
      }
      this._verifyGitBlob(content.sha, bytes);
      return { status: 200, etag: response.headers.get('etag'), bytes };
    }
    if (content.encoding === 'none' && typeof content.sha === 'string') {
      const bytes = await this._readBlob(settings, content.sha, token);
      this._verifyGitBlob(content.sha, bytes);
      return { status: 200, etag: response.headers.get('etag'), bytes };
    }
    throw new SnapshotSyncFault('corrupt', 'unsupported-content-encoding');
  }

  private _repoPath(settings: SnapshotSyncSettings) {
    if (
      !/^[A-Za-z0-9_.-]+$/.test(settings.owner) ||
      !/^[A-Za-z0-9_.-]+$/.test(settings.repository)
    ) {
      throw new SnapshotSyncFault('corrupt', 'invalid-repository-settings');
    }
    return `${encodeURIComponent(settings.owner)}/${encodeURIComponent(settings.repository)}`;
  }

  private async _readBlob(
    settings: SnapshotSyncSettings,
    blobSha: string,
    token: string
  ): Promise<Buffer> {
    if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(blobSha)) {
      throw new SnapshotSyncFault('corrupt', 'invalid-blob-sha');
    }
    let response: SnapshotHttpResponse;
    try {
      response = await this._request(
        `/repos/${this._repoPath(settings)}/git/blobs/${encodeURIComponent(blobSha)}`,
        token
      );
    } catch (error) {
      if (error instanceof SnapshotSyncFault && error.code === 'api-not-found') {
        throw new SnapshotSyncFault('corrupt', 'snapshot-blob-not-found');
      }
      throw error;
    }
    let json: { sha?: string; encoding?: string; content?: string };
    try {
      json = await response.json();
    } catch {
      throw new SnapshotSyncFault('corrupt', 'invalid-blob-response');
    }
    if (json.sha !== blobSha || json.encoding !== 'base64' || typeof json.content !== 'string') {
      throw new SnapshotSyncFault('corrupt', 'invalid-blob-content');
    }
    const encoded = json.content.replace(/\s/g, '');
    const bytes = Buffer.from(encoded, 'base64');
    if (bytes.toString('base64') !== encoded) {
      throw new SnapshotSyncFault('corrupt', 'invalid-blob-encoding');
    }
    return bytes;
  }

  private _verifyGitBlob(blobSha: string | undefined, bytes: Buffer) {
    if (typeof blobSha !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(blobSha)) {
      throw new SnapshotSyncFault('corrupt', 'missing-blob-sha');
    }
    const hashName = blobSha.length === 64 ? 'sha256' : 'sha1';
    const expected = crypto
      .createHash(hashName)
      .update(Buffer.from(`blob ${bytes.byteLength}\0`, 'utf8'))
      .update(bytes)
      .digest('hex');
    if (expected !== blobSha.toLowerCase()) {
      throw new SnapshotSyncFault('corrupt', 'blob-integrity-failed');
    }
  }

  private async _request(
    path: string,
    token: string,
    etag?: string | null
  ): Promise<SnapshotHttpResponse> {
    const controller = new AbortController();
    const stage = this._requestStage(path);
    const timeout = setTimeout(() => controller.abort(), this.timeoutMs);
    const headers: Record<string, string> = {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (etag) headers['If-None-Match'] = etag;
    try {
      const response = await this.fetcher(`${this.apiBaseUrl}${path}`, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      if (response.status === 304) {
        return { status: response.status, headers: response.headers, json: async () => null };
      }
      if (response.status === 401) {
        throw new SnapshotSyncFault('authentication', 'http-401');
      }
      if (response.status === 403) {
        const retryAfterMs = this._retryAfter(response.headers);
        if (response.headers.get('x-ratelimit-remaining') === '0' || retryAfterMs != null) {
          throw new SnapshotSyncFault('rate-limit', 'http-403-rate-limited', retryAfterMs);
        }
        throw new SnapshotSyncFault('authentication', 'http-403-forbidden');
      }
      if (response.status === 429) {
        throw new SnapshotSyncFault(
          'rate-limit',
          'http-429-rate-limited',
          this._retryAfter(response.headers)
        );
      }
      if (response.status === 404) throw new SnapshotSyncFault('api-not-found', 'http-404');
      if (!response.ok) throw new SnapshotSyncFault('network', `http-${response.status}-${stage}`);
      // Keep the timeout active through the response body. Fetch resolves at headers, so merely
      // timing the fetch promise would leave a stalled GitHub body request without a deadline.
      const body = await response.text();
      return {
        status: response.status,
        headers: response.headers,
        json: async () => JSON.parse(body),
      };
    } catch (error) {
      if (error instanceof SnapshotSyncFault) throw error;
      if (controller.signal.aborted) throw new SnapshotSyncFault('timeout', 'request-timeout');
      throw new SnapshotSyncFault('network', this._networkFailureDetail(error, stage));
    } finally {
      clearTimeout(timeout);
    }
  }

  private _retryAfter(headers: Headers) {
    const retryAfter = headers.get('retry-after');
    if (retryAfter) {
      const seconds = Number(retryAfter);
      if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
      const date = Date.parse(retryAfter);
      if (Number.isFinite(date)) return Math.max(0, date - Date.now());
    }
    const reset = Number(headers.get('x-ratelimit-reset'));
    return Number.isFinite(reset) && reset > 0 ? Math.max(0, reset * 1000 - Date.now()) : null;
  }
}
