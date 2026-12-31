const test = require('node:test');
const assert = require('node:assert/strict');
const { createLogger } = require('../logger');

function capture(options = {}) {
  const lines = [];
  const logger = createLogger({
    stream: { write: (line) => lines.push(line) },
    clock: () => new Date('2026-10-19T00:05:09Z'),
    color: false,
    debug: false,
    ...options
  });
  return { logger, output: () => lines.join('') };
}

function missingDependency() {
  const error = new Error("Cannot find package 'link-preview-js' imported from /app/baileys/link-preview.js");
  error.code = 'ERR_MODULE_NOT_FOUND';
  error.stack = `Error [${error.code}]: ${error.message}\n    at getUrlInfo (/app/baileys/link-preview.js:10:2)`;
  return error;
}

test('Baileys trace objects retain the actual dependency failure without dumping escaped stacks', () => {
  const { logger, output } = capture();
  logger.warn({ msgId: 'private-message-id', trace: missingDependency().stack }, 'url generation failed');
  assert.match(output(), /ERR_MODULE_NOT_FOUND/);
  assert.match(output(), /Cannot find package 'link-preview-js'/);
  assert.doesNotMatch(output(), /private-message-id|\\n|\bat .*link-preview\.js/);
  assert.equal(output().trim().split('\n').length, 1);
});

test('nested error causes preserve their code and message through the public logger interface', () => {
  const { logger, output } = capture();
  logger.error({ err: new Error('Preview unavailable', { cause: missingDependency() }) }, 'Send failed');
  assert.match(output(), /Preview unavailable/);
  assert.match(output(), /ERR_MODULE_NOT_FOUND/);
  assert.match(output(), /Cannot find package 'link-preview-js'/);
});

test('serialized error causes and escaped trace input remain readable', () => {
  const { logger, output } = capture();
  logger.warn({ error: { message: 'Outer failure', cause: { code: 'EDEPENDENCY', message: 'Dependency missing' } } }, 'Preview failed');
  logger.warn({ trace: "Error [ERR_MODULE_NOT_FOUND]: Cannot find package 'link-preview-js'\\n    at getUrlInfo (/app/preview.js:10:2)" }, 'url generation failed');
  assert.match(output(), /Outer failure/);
  assert.match(output(), /EDEPENDENCY/);
  assert.match(output(), /Dependency missing/);
  assert.match(output(), /ERR_MODULE_NOT_FOUND/);
  assert.doesNotMatch(output(), /\\n|at getUrlInfo/);
});

test('structured payloads, authentication data, identifiers and inline secrets never reach the terminal', () => {
  for (const debug of [false, true]) {
    const { logger, output } = capture({ debug });
    const child = logger.child({ subsystem: 'WHATSAPP', auth: { token: 'child-secret' }, pid: 987654 });
    child.warn({
      pid: 876543, hostname: 'private-host', token: 'field-secret', creds: { noiseKey: 'key-secret' },
      message: { conversation: 'private conversation', extendedTextMessage: { text: 'private body' } },
      frame: { content: 'private frame' }, xml: 'private xml',
      err: new Error('request rejected: token=inline-secret Authorization: Bearer bearer-secret remote=628123456789@s.whatsapp.net')
    }, 'Transport failed');
    assert.doesNotMatch(output(), /child-secret|987654|876543|private-host|field-secret|key-secret|private conversation|private body|private frame|private xml|inline-secret|bearer-secret|628123456789/);
    assert.match(output(), /REDACTED/);
  }
});

test('multiline input and terminal controls cannot forge unprefixed log entries', () => {
  const { logger, output } = capture();
  logger.error('[PESAN] Request failed\nFORGED ENTRY\r\u001b[31m', new Error('bad input\nSECOND FORGED ENTRY'));
  assert.equal(output().trim().split('\n').length, 1);
  assert.doesNotMatch(output(), /\u001b|\r/);
  assert.match(output(), /^07:05:09 WIB\s+ERROR\s+\[PESAN\]/);
});

test('children share the destination and support Baileys levels without disclosing child bindings', () => {
  const { logger, output } = capture();
  const child = logger.child({ class: 'WHATSAPP', secret: 'not-for-output' });
  const nested = child.child({});
  child.trace('hidden trace');
  child.debug('hidden debug');
  nested.info('child status');
  child.level = 'trace';
  child.trace('enabled trace');
  child.debug('enabled debug');
  child.warn('child warning');
  child.error('child failure');
  assert.equal(logger.level, 'info');
  assert.match(output(), /\[WHATSAPP\].*child status/);
  assert.match(output(), /enabled trace/);
  assert.match(output(), /enabled debug/);
  assert.doesNotMatch(output(), /hidden trace|hidden debug|not-for-output/);
});

test('legacy scheduler calls keep both their subsystem and error detail', () => {
  const { logger, output } = capture();
  logger.error('[SCHEDULER] Delivery failed:', 'EIO: disk full');
  assert.match(output(), /\[SCHEDULER\]/);
  assert.match(output(), /EIO: disk full/);
});

test('debug mode exposes readable prefixed stack frames and trace events, not raw JSON', () => {
  const { logger, output } = capture({ debug: true });
  const cause = missingDependency();
  cause.stack = `${cause.name} [${cause.code}]: ${cause.message}\n    at getUrlInfo (/app/preview.js:10:2)`;
  logger.error(new Error('Preview unavailable', { cause }), 'Send failed');
  logger.trace({ auth: 'hidden-auth-data' }, 'trace event');
  assert.match(output(), /at getUrlInfo/);
  assert.match(output(), /ERR_MODULE_NOT_FOUND/);
  assert.match(output(), /trace event/);
  assert.doesNotMatch(output(), /hidden-auth-data|\\n|"level":|"pid":|"hostname":/);
  for (const line of output().trimEnd().split('\n')) assert.match(line, /^07:05:09 WIB\s+(?:ERROR|TRACE)\s+\[/);
});
