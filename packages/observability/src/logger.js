import { redactValue } from './redact.js';

const LEVELS = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
  silent: 100
};

export function createLogger(options = {}) {
  const {
    service = 'aifusion',
    level = process.env.LOG_LEVEL || 'info',
    baseContext = {},
    sink = (entry) => {
      const line = JSON.stringify(entry);
      if (entry.level === 'error') {
        process.stderr.write(`${line}\n`);
      } else {
        process.stdout.write(`${line}\n`);
      }
    }
  } = options;

  const threshold = LEVELS[level] ?? LEVELS.info;

  function emit(logLevel, message, meta = {}) {
    if ((LEVELS[logLevel] ?? LEVELS.info) < threshold) {
      return null;
    }
    const entry = {
      timestamp: new Date().toISOString(),
      level: logLevel,
      service,
      message: redactValue(String(message)),
      ...redactValue(baseContext),
      ...redactValue(meta)
    };
    sink(entry);
    return entry;
  }

  return {
    debug: (msg, meta) => emit('debug', msg, meta),
    info: (msg, meta) => emit('info', msg, meta),
    warn: (msg, meta) => emit('warn', msg, meta),
    error: (msg, meta) => emit('error', msg, meta),
    child(extraContext = {}) {
      return createLogger({
        service,
        level,
        sink,
        baseContext: { ...baseContext, ...extraContext }
      });
    }
  };
}
