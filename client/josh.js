export function displayJoshReply(reply) {
  const prefix = `About "${reply.word}": `;
  const advice = reply.message.startsWith(prefix) ? reply.message.slice(prefix.length) : reply.message;
  const words = advice.match(/[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu) || [];
  return words.some(word => word.toLowerCase() === reply.word.toLowerCase()) ? advice : `Here's a thought on ${reply.word}: ${advice}`;
}

export async function askJosh(server, question, signal, seen = []) {
  let url;
  try { url = new URL(server); }
  catch { throw new Error('Enter a valid game server address in Connection settings before asking Josh.'); }
  if (!['ws:', 'wss:'].includes(url.protocol)) throw new Error('Josh needs a ws:// or wss:// game server address.');
  url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
  url.pathname = '/ask-josh'; url.search = ''; url.hash = '';
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(new DOMException('Josh did not answer within 10 seconds.', 'TimeoutError')), 10000);
  const combined = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  try {
    const response = await fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question, seen }), signal: combined,
    });
    let reply;
    try { reply = await response.json(); }
    catch (error) {
      if (combined.aborted) throw combined.reason;
      throw new Error('Josh returned an unreadable reply. The server may still be waking up.', { cause: error });
    }
    if (!response.ok) throw new Error(typeof reply?.error === 'string' ? reply.error : `Josh is unavailable (${response.status}). Please try again.`);
    if (!reply || typeof reply.word !== 'string' || !reply.word || typeof reply.message !== 'string' || typeof reply.art !== 'string' ||
        !reply.message.includes(reply.word) || !reply.art.includes(reply.word) || !Number.isInteger(reply.adviceId) || reply.adviceId < 0)
      throw new Error('Josh returned an incomplete reply. Please try again.');
    return reply;
  } finally { clearTimeout(timer); }
}
