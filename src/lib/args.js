/**
 * Tiny argv parser: `--key value`, `--key=value`, `--no-key`, repeated keys become arrays.
 * No dependency, no surprises.
 */

/**
 * @param {string[]} argv
 * @returns {{ flags: Record<string, string | number | boolean | string[]>, positional: string[] }}
 */
export function parseArgs(argv) {
  /** @type {Record<string, string | number | boolean | string[]>} */
  const flags = {};
  /** @type {string[]} */
  const positional = [];

  const set = (/** @type {string} */ key, /** @type {string | number | boolean} */ value) => {
    const existing = flags[key];
    if (existing === undefined) {
      flags[key] = value;
      return;
    }
    if (Array.isArray(existing)) {
      existing.push(String(value));
      return;
    }
    flags[key] = [String(existing), String(value)];
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (!arg.startsWith('--') && !arg.startsWith('-')) {
      positional.push(arg);
      continue;
    }
    const body = arg.replace(/^--?/, '');
    const eq = body.indexOf('=');
    if (eq >= 0) {
      set(body.slice(0, eq), coerce(body.slice(eq + 1)));
      continue;
    }
    if (body.startsWith('no-')) {
      flags[body.slice(3)] = false;
      continue;
    }
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith('-')) {
      set(body, coerce(next));
      index += 1;
      continue;
    }
    set(body, true);
  }
  return { flags, positional };
}

/**
 * @param {string} value
 * @returns {string | number}
 */
function coerce(value) {
  if (/^-?\d+$/.test(value)) return Number.parseInt(value, 10);
  if (/^-?\d*\.\d+$/.test(value)) return Number.parseFloat(value);
  if (value === 'true') return 'true';
  if (value === 'false') return 'false';
  return value;
}

/**
 * @param {Record<string, string | number | boolean | string[]>} flags
 * @param {string} key
 * @param {number} fallback
 * @returns {number}
 */
export function numberFlag(flags, key, fallback) {
  const value = flags[key];
  if (value === undefined) return fallback;
  const parsed = Number(Array.isArray(value) ? value[0] : value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/**
 * @param {Record<string, string | number | boolean | string[]>} flags
 * @param {string} key
 * @param {string} fallback
 * @returns {string}
 */
export function stringFlag(flags, key, fallback) {
  const value = flags[key];
  if (value === undefined || typeof value === 'boolean') return fallback;
  return String(Array.isArray(value) ? value[value.length - 1] : value);
}

/**
 * `--source a --source b` and `--source a,b` both work.
 *
 * @param {Record<string, string | number | boolean | string[]>} flags
 * @param {string} key
 * @returns {string[]}
 */
export function listFlag(flags, key) {
  const value = flags[key];
  if (value === undefined || typeof value === 'boolean') return [];
  const parts = Array.isArray(value) ? value : [String(value)];
  return parts
    .flatMap((part) => part.split(','))
    .map((part) => part.trim())
    .filter(Boolean);
}

/** @param {boolean | undefined} value */
export function boolFlag(value) {
  return value === true || value === 'true';
}

export const HELP = {
  harvest: `Usage: npm run harvest -- [options]

  --source <id[,id]>   restrict to a source (agenticskills, skills.sh)
  --concurrency <n>    parallel page reads (default 6)
  --timeout <ms>       per-request timeout (default 12000)
  --retries <n>        retries per request (default 2)
  --max-age <hours>    re-read a detail page older than this (default 24)
  --force              re-read everything listed
  --max-details <n>    stop after n page reads this run (0 = unlimited)
  --budget <seconds>   stop scheduling new reads after this wall-clock budget
  --preview <n>        SKILL.md previews to fetch this run (0 = none)
  --cache <dir>        harvest cache directory (default .cache/harvest)
  --quiet --verbose --json
`,
  build: `Usage: npm run build -- [options]

  --cache <dir>        harvest cache directory (default .cache/harvest)
  --out <dir>          snapshot directory (default data)
  --publish <dir>      also write the static subset (raw files only) here, e.g. v1
  --source <id[,id]>   restrict to a source
  --ttl <seconds>      suggested client revalidation interval (default 900)
  --quiet --verbose --json
`,
  publish: `Usage: npm run publish:snapshot -- [options]

  --data <dir>         snapshot to read (default data)
  --out <dir>          static directory to write (default v1)
  --quiet --verbose --json
`,
  serve: `Usage: npm run serve -- [options]

  --port <n>           port (default 8787, 0 picks a free one)
  --host <host>        bind address (default 127.0.0.1)
  --data <dir>         snapshot directory (default data)
  --refresh <ms>       how often to look for a newer snapshot (default 15000, 0 = never)
  --quiet --verbose
`,
  verify: `Usage: npm run verify -- [options]

  --data <dir>         snapshot directory (default data)
  --json               machine-readable report
`,
};
