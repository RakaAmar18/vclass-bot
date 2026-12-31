const chalk = require('chalk');
const pino = require('pino');

const LEVEL_NAMES = { 10: 'TRACE', 20: 'DEBUG', 30: 'INFO', 40: 'WARN', 50: 'ERROR', 60: 'FATAL' };
const LEVEL_COLORS = { TRACE: 'gray', DEBUG: 'cyan', INFO: 'green', WARN: 'yellow', ERROR: 'red', FATAL: 'red' };

function redact(text) {
  return String(text)
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*(?:\u0007|$))/g, '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/(["']?(?:authorization|auth|creds|password|passwd|token|access[_-]?token|refresh[_-]?token|secret|api[_-]?key|session[_-]?key|noiseKey|signedIdentityKey|conversation|caption|body|text|pid|hostname)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)[^\s/@:]+:[^\s/@]+@/gi, '$1[REDACTED]@')
    .replace(/([?&][^\s=&#]+)=([^\s&#]*)/g, '$1=[REDACTED]')
    .replace(/\b\d+(?::\d+)?@(?:s\.whatsapp\.net|c\.us|lid|g\.us)\b/g, '[REDACTED:JID]');
}

function oneLine(text) {
  return redact(text).replace(/\s+/g, ' ').trim();
}

function subsystemName(value) {
  return oneLine(value).replace(/[^a-z0-9_.-]/gi, '').slice(0, 24).toUpperCase() || 'APP';
}

function logRecord(args, debug) {
  const messages = [];
  const errors = [];
  const stacks = [];
  const seen = new Set();
  let subsystem;

  function trace(value) {
    if (typeof value !== 'string') return;
    const text = value.includes('\n') ? value : value.replace(/\\(?:r\\)?n(?=\s*(?:at |Caused by:))/g, '\n');
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines[0] && !/^at\s/.test(lines[0])) errors.push(oneLine(lines[0]));
    for (const line of lines.slice(1)) {
      if (/^(?:Caused by:|cause:)/i.test(line)) errors.push(oneLine(line));
    }
    if (debug) stacks.push(...lines.map(oneLine));
  }

  function error(value) {
    if (!value || seen.has(value)) return;
    if (typeof value === 'string') { trace(value); return; }
    if (typeof value !== 'object') return;
    seen.add(value);
    const message = typeof value.message === 'string' ? oneLine(value.message) : '';
    const stackCode = typeof value.stack === 'string' ? value.stack.split(/\r?\n/, 1)[0].match(/\[([A-Z][A-Z0-9_]+)\]/)?.[1] : '';
    const code = typeof value.code === 'string' || typeof value.code === 'number' ? oneLine(value.code) : stackCode;
    if (message || code) errors.push(`${code ? `[${code}] ` : ''}${message}`.trim());
    if (!message || debug) trace(value.stack);
    if (value.cause) error(value.cause);
  }

  for (const value of args) {
    if (value instanceof Error) { error(value); continue; }
    if (value && typeof value === 'object') {
      if (typeof value.subsystem === 'string') subsystem = subsystemName(value.subsystem);
      if (typeof value.msg === 'string') messages.push(oneLine(value.msg));
      if (typeof value.stack === 'string' || (value.code !== undefined && typeof value.message === 'string')) error(value);
      error(value.err);
      error(value.error);
      error(value.cause);
      trace(value.trace);
      continue;
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') messages.push(oneLine(value));
  }
  let message = messages.join(' ');
  const prefix = message.match(/^\[([a-z0-9_.-]+)\]\s*/i);
  if (prefix) {
    subsystem = subsystemName(prefix[1]);
    message = message.slice(prefix[0].length);
  }
  const record = { msg: [...new Set([message, ...errors].filter(Boolean))].join(' · ') };
  if (subsystem) record.subsystem = subsystem;
  if (debug && stacks.length) record.stack = [...new Set(stacks)];
  return record;
}

function createLogger({
  stream = process.stdout, clock = () => new Date(), debug = process.env.VCLASS_DEBUG === '1',
  color = Boolean(stream.isTTY), level = debug ? 'trace' : 'info', subsystem = 'APP'
} = {}) {
  const colors = new chalk.Instance({ level: color ? 1 : 0 });
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta', hourCycle: 'h23', hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const root = pino({
    base: { subsystem: subsystemName(subsystem) },
    timestamp: false,
    level,
    hooks: { logMethod(args, method) { method.call(this, logRecord(args, debug)); } }
  }, {
    write(json) {
      const record = JSON.parse(json);
      const name = LEVEL_NAMES[record.level] || 'INFO';
      const label = colors[LEVEL_COLORS[name]](name.padEnd(5));
      const prefix = `${time.format(clock())} WIB ${label} [${subsystemName(record.subsystem)}]`;
      stream.write(`${prefix} ${record.msg}\n`);
      for (const line of record.stack || []) stream.write(`${prefix}   ${line}\n`);
    }
  });
  // Keep Pino's level/child interface, but never bind transport payloads or credentials.
  const child = root.child;
  function safeChildren(logger) {
    logger.child = function (bindings = {}, options) {
      const name = bindings?.subsystem || bindings?.class;
      return safeChildren(child.call(this, name ? { subsystem: subsystemName(name) } : {}, options));
    };
    return logger;
  }
  return safeChildren(root);
}

const logger = createLogger();
module.exports = { logger, createLogger };
