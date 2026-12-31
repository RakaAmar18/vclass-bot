const { randomBytes } = require('node:crypto');

// Business envelope for production native-flow messages.
// https://github.com/itsliaaa/baileys/blob/main/lib/WABinary/generic-utils.js
function interactiveMetadata(now = Date.now()) {
  return [{ tag: 'biz', attrs: {
    actual_actors: '2', host_storage: '2', privacy_mode_ts: String(Math.floor(now / 1000))
  }, content: [
    { tag: 'interactive', attrs: { type: 'native_flow', v: '1' }, content: [
      { tag: 'native_flow', attrs: { v: '9', name: 'mixed' } }
    ] },
    { tag: 'quality_control', attrs: {
      decision_id: randomBytes(20).toString('hex'), source_type: 'third_party'
    }, content: [{ tag: 'decision_source', attrs: { value: 'df' } }] }
  ] }];
}

module.exports = { interactiveMetadata };
