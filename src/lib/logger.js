/** Minimal structured logging: one line per event, `--quiet` silences info, `--verbose` adds steps. */

/** @typedef {'debug' | 'info' | 'warn' | 'error'} Level */

const ORDER = /** @type {Record<Level, number>} */ ({ debug: 10, info: 20, warn: 30, error: 40 });

/**
 * @param {{ level?: Level, quiet?: boolean, verbose?: boolean, json?: boolean }} [options]
 */
export function createLogger(options = {}) {
  /** @type {Level} */
  const threshold = options.verbose ? 'debug' : options.quiet ? 'warn' : (options.level ?? 'info');
  const json = options.json ?? false;

  /**
   * @param {Level} level
   * @param {string} event
   * @param {Record<string, unknown>} [fields]
   */
  const write = (level, event, fields = {}) => {
    if (ORDER[level] < ORDER[threshold]) return;
    if (json) {
      process.stderr.write(`${JSON.stringify({ level, event, at: new Date().toISOString(), ...fields })}\n`);
      return;
    }
    const extra = Object.entries(fields)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => `${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`)
      .join(' ');
    process.stderr.write(`${level === 'debug' ? '\u00b7' : level === 'info' ? '\u203a' : level.toUpperCase()} ${event}${extra ? ` ${extra}` : ''}\n`);
  };

  return {
    debug: (/** @type {string} */ event, /** @type {Record<string, unknown>} */ fields) => write('debug', event, fields),
    info: (/** @type {string} */ event, /** @type {Record<string, unknown>} */ fields) => write('info', event, fields),
    warn: (/** @type {string} */ event, /** @type {Record<string, unknown>} */ fields) => write('warn', event, fields),
    error: (/** @type {string} */ event, /** @type {Record<string, unknown>} */ fields) => write('error', event, fields),
    /** @param {string} message */
    out: (message) => process.stdout.write(`${message}\n`),
  };
}

/** @typedef {ReturnType<typeof createLogger>} Logger */
