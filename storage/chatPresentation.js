function plainText(value) {
  return String(value ?? '').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '');
}

// For bot-owned command examples, not arbitrary announcement/message bodies.
function codeBlock(command, { multiline = false } = {}) {
  const content = multiline ? String(command).replace(/ \| /g, '\n| ') : String(command);
  return `\`\`\`\n${content}\n\`\`\``;
}

module.exports = { plainText, codeBlock };
