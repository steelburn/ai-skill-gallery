/**
 * Catalog ids are readable (`skill:skills.sh/vercel-labs/skills/find-skills`) but not
 * filesystem-safe: two `:` and three `/`. Detail shards are stored under the base64url of the
 * id, which is reversible, collision-free and cannot escape the directory.
 */

import { createHash } from 'node:crypto';

/**
 * @param {string} id
 * @returns {string}
 */
export function encodeId(id) {
  return Buffer.from(id, 'utf8').toString('base64url');
}

/**
 * @param {string} encoded
 * @returns {string | undefined} undefined when the payload is not valid base64url
 */
export function decodeId(encoded) {
  if (!/^[A-Za-z0-9_-]+$/.test(encoded)) return undefined;
  try {
    const id = Buffer.from(encoded, 'base64url').toString('utf8');
    return encodeId(id) === encoded.replace(/=+$/, '') ? id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Stable, short content fingerprint used for `If-None-Match` and change detection.
 *
 * @param {string} value
 * @param {number} [length]
 * @returns {string}
 */
export function fingerprint(value, length = 32) {
  return createHash('sha256').update(value).digest('hex').slice(0, length);
}

/**
 * Slug ids survive URL round-trips; this keeps query strings and logs readable.
 *
 * @param {string} value
 * @returns {string}
 */
export function slugify(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
