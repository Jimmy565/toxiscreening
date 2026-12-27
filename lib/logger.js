/**
 * Minimal structured JSON logger.
 *
 * Every line is a JSON object with `time`, `level`, `message` and any extra
 * metadata fields. Level is controlled by the LOG_LEVEL environment variable
 * (debug | info | warn | error | silent). Under the Node test runner the
 * default level is `warn` so test output stays readable.
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 100 };

const isTestRuntime = process.env.NODE_ENV === 'test'
  || process.execArgv.some((arg) => arg.startsWith('--test'));

const configuredLevel = String(process.env.LOG_LEVEL || (isTestRuntime ? 'warn' : 'info')).toLowerCase();
const threshold = LEVELS[configuredLevel] ?? LEVELS.info;

const write = (level, message, meta = {}) => {
  if (LEVELS[level] < threshold) return;

  const entry = { time: new Date().toISOString(), level, message, ...meta };
  const line = `${JSON.stringify(entry)}\n`;

  if (level === 'error' || level === 'warn') {
    process.stderr.write(line);
  } else {
    process.stdout.write(line);
  }
};

module.exports = {
  debug: (message, meta) => write('debug', message, meta),
  info: (message, meta) => write('info', message, meta),
  warn: (message, meta) => write('warn', message, meta),
  error: (message, meta) => write('error', message, meta),
  isTestRuntime,
};
