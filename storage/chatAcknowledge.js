const isTestRunner = Boolean(
  process.env.NODE_ENV === 'test'
  || process.env.VCLASS_TEST
  || (Array.isArray(process.execArgv) && process.execArgv.some((a) => a.startsWith('--test')))
);

async function acknowledge(socket, from, msg, delayMs) {
  const waitMs = delayMs !== undefined ? delayMs : (isTestRunner ? 0 : 500);
  if (socket?.sendMessage && msg?.key && from) {
    try {
      await socket.sendMessage(from, { react: { text: '⏳', key: msg.key } });
    } catch {
      // Reactions are progressive enhancement; failure must not block command processing.
    }
  }
  if (waitMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, waitMs));
  }
}

module.exports = { acknowledge, isTestRunner };
