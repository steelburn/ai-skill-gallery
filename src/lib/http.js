/**
 * HTTP primitives for the harvest stage: one fetch helper with timeouts, bounded retries and
 * `Retry-After` support, plus a concurrency limiter. Nothing in the server path uses this file.
 */

export const VERSION = '0.1.0';

/** Identifies the crawler to the source sites and keeps them reachable. */
export const DEFAULT_USER_AGENT = `ai-skill-gallery/${VERSION} (+https://github.com/steelburn/ai-skill-gallery)`;

/** A failed upstream read. `retryable` says whether the caller may try again later. */
export class HttpError extends Error {
  /**
   * @param {string} message
   * @param {{ status?: number, url?: string, retryable?: boolean }} [info]
   */
  constructor(message, info = {}) {
    super(message);
    this.name = 'HttpError';
    this.status = info.status;
    this.url = info.url;
    this.retryable = info.retryable ?? false;
  }
}

/** @param {number} ms */
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `Retry-After` is either delta-seconds or an HTTP date; both are capped so a hostile header
 * cannot stall a harvest run.
 *
 * @param {string | null} value
 * @param {number} capMs
 */
function retryAfterMs(value, capMs) {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.min(Math.max(seconds, 0) * 1000, capMs);
  const at = Date.parse(value);
  if (Number.isFinite(at)) return Math.min(Math.max(at - Date.now(), 0), capMs);
  return undefined;
}

/**
 * Read one URL as text, retrying transient failures with exponential backoff.
 *
 * @param {string} url
 * @param {{
 *   timeoutMs?: number,
 *   retries?: number,
 *   userAgent?: string,
 *   accept?: string,
 *   backoffMs?: number,
 *   maxRetryAfterMs?: number,
 *   signal?: AbortSignal,
 *   ifNoneMatch?: string,
 *   ifModifiedSince?: string,
 *   onRetry?: (info: { url: string, attempt: number, delayMs: number, reason: string }) => void,
 * }} [options]
 * @returns {Promise<{ url: string, status: number, body: string, notModified: boolean, etag?: string, lastModified?: string, ms: number }>}
 */
export async function fetchText(url, options = {}) {
  const {
    timeoutMs = 10_000,
    retries = 2,
    userAgent = DEFAULT_USER_AGENT,
    accept = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
    backoffMs = 500,
    maxRetryAfterMs = 15_000,
    signal,
    ifNoneMatch,
    ifModifiedSince,
    onRetry,
  } = options;

  /** @type {HttpError | undefined} */
  let last;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const started = Date.now();
    try {
      /** @type {Record<string, string>} */
      const headers = { 'user-agent': userAgent, accept, 'accept-encoding': 'gzip, br' };
      if (ifNoneMatch) headers['if-none-match'] = ifNoneMatch;
      if (ifModifiedSince) headers['if-modified-since'] = ifModifiedSince;
      const response = await fetch(url, {
        redirect: 'follow',
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs),
        headers,
      });
      if (response.status === 304) {
        return {
          url: response.url || url,
          status: 304,
          body: '',
          notModified: true,
          etag: response.headers.get('etag') ?? ifNoneMatch,
          lastModified: response.headers.get('last-modified') ?? ifModifiedSince,
          ms: Date.now() - started,
        };
      }
      if (response.ok) {
        const body = await response.text();
        return {
          url: response.url || url,
          status: response.status,
          body,
          notModified: false,
          etag: response.headers.get('etag') ?? undefined,
          lastModified: response.headers.get('last-modified') ?? undefined,
          ms: Date.now() - started,
        };
      }
      const retryable = response.status === 429 || response.status === 408 || response.status >= 500;
      last = new HttpError(`HTTP ${response.status} for ${url}`, { status: response.status, url, retryable });
      if (!retryable || attempt === retries) throw last;
      const wait = retryAfterMs(response.headers.get('retry-after'), maxRetryAfterMs) ?? backoffMs * 2 ** attempt;
      onRetry?.({ url, attempt: attempt + 1, delayMs: wait, reason: `HTTP ${response.status}` });
      await sleep(wait);
    } catch (error) {
      if (signal?.aborted) throw error;
      if (error instanceof HttpError) {
        if (!error.retryable || attempt === retries) throw error;
        continue;
      }
      const reason = error instanceof Error ? error.message : String(error);
      last = new HttpError(`request failed for ${url}: ${reason}`, { url, retryable: true });
      if (attempt === retries) throw last;
      const wait = backoffMs * 2 ** attempt;
      onRetry?.({ url, attempt: attempt + 1, delayMs: wait, reason });
      await sleep(wait);
    }
  }
  throw last ?? new HttpError(`request failed for ${url}`, { url });
}

/**
 * Run `worker` over `items` with at most `limit` in flight. Rejections propagate, but the caller
 * decides what to do with them: the harvest stage collects per-item failures instead of aborting.
 *
 * @template T, R
 * @param {readonly T[]} items
 * @param {number} limit
 * @param {(item: T, index: number) => Promise<R>} worker
 * @returns {Promise<R[]>} results in input order
 */
export async function mapLimit(items, limit, worker) {
  const size = Math.max(1, Math.trunc(limit));
  /** @type {R[]} */
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(size, items.length) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}
