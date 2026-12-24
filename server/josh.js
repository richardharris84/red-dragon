import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { joshTopics } from './josh-templates.js';

class JoshError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const ignored = new Set('a an the is are can i you how what do does to me about my your why when where should will would please josh tell of and on in with it'.split(' '));
const advicePool = [...new Set(joshTopics.flatMap(topic => topic.advice))];
export function joshReply(question, seen = []) {
  if (typeof question !== 'string' || question.length > 240 || [...question].some(char => char.codePointAt(0) < 32 || char.codePointAt(0) === 127)) {
    throw new JoshError(400, 'Ask a question of up to 240 characters without control characters.');
  }
  const words = question.match(/[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*/gu);
  if (!words?.length) throw new JoshError(400, 'Ask Josh a short question containing a word.');
  const topic = joshTopics.find(value => value.pattern.test(question)) || joshTopics.at(-1);
  const word = words.find(value => value.toLowerCase() === topic.word) || words.find(value => !ignored.has(value.toLowerCase())) || words[0];
  const hash = [...question].reduce((value, char) => (value * 31 + char.codePointAt(0)) >>> 0, 0);
  if (!Array.isArray(seen) || seen.length > advicePool.length ||
      seen.some(id => !Number.isInteger(id) || id < 0 || id >= advicePool.length))
    throw new JoshError(400, 'Invalid Josh answer history.');
  const used = new Set(seen);
  const relevant = topic.advice.filter(advice => !used.has(advicePool.indexOf(advice)));
  const unused = advicePool.filter((_advice, id) => !used.has(id));
  const choices = relevant.length ? relevant : unused.length ? unused : topic.advice;
  const advice = choices[hash % choices.length];
  return { word, message: `About "${word}": ${advice}`, adviceId: advicePool.indexOf(advice) };
}
export function renderDragon(message, signal) {
  const script = fileURLToPath(new URL('./vendor/cowsay/cowsay', import.meta.url));
  // Classic cowsay recognizes explicit cowfile paths by a forward slash, even on Windows.
  const cow = fileURLToPath(new URL('./vendor/cowsay/dragon.cow', import.meta.url)).replaceAll('\\', '/');
  return new Promise((resolve, reject) => {
    const child = execFile(process.env.PERL_BIN || 'perl', ['-CS', script, '-f', cow, '-n'], {
      signal, timeout: 8000, maxBuffer: 16384, windowsHide: true,
    }, (error, stdout) => error ? reject(error) : resolve(stdout));
    child.stdin.on('error', reject);
    child.stdin.end(message);
  });
}
function readQuestion(request, signal, maxBytes = 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let bytes = 0;
    const finish = (callback, value) => {
      request.off('data', data); request.off('end', end); signal.removeEventListener('abort', abort);
      callback(value);
    };
    const data = chunk => {
      bytes += chunk.length;
      if (bytes > maxBytes) { finish(reject, new JoshError(413, 'Your question is too large.')); request.resume(); }
      else chunks.push(chunk);
    };
    const end = () => finish(resolve, Buffer.concat(chunks).toString('utf8'));
    const abort = () => finish(reject, signal.reason);
    request.on('data', data); request.once('end', end);
    request.once('error', error => finish(reject, error));
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
export function createJoshHandler(origins, { render = renderDragon, deadlineMs = 8000, archive } = {}) {
  if (!archive) throw new Error('Josh requires a persistent message archive.');
  let active = 0, count = 0, windowStart = Date.now();
  return async (request, response) => {
    const send = (status, value) => {
      if (response.destroyed) return;
      response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(value));
    };
    if (!origins.includes(request.headers.origin)) { request.resume(); send(403, { error: 'This origin cannot ask Josh.' }); return; }
    response.setHeader('Access-Control-Allow-Origin', request.headers.origin);
    response.setHeader('Vary', 'Origin');
    if (request.method === 'OPTIONS') {
      response.writeHead(204, { 'Access-Control-Allow-Methods': 'POST', 'Access-Control-Allow-Headers': 'Content-Type' }); response.end(); return;
    }
    if (request.method !== 'POST') { response.setHeader('Allow', 'POST, OPTIONS'); send(405, { error: 'Ask Josh using POST.' }); return; }
    const type = request.headers['content-type'] || '';
    if (!/^(text\/plain|application\/json)(?:;|$)/i.test(type)) { request.resume(); send(415, { error: 'Send your question as plain text or JSON.' }); return; }
    if (Date.now() - windowStart >= 60000) { count = 0; windowStart = Date.now(); }
    if (active >= 2 || count >= 60) {
      request.resume(); response.setHeader('Retry-After', '60'); send(429, { error: 'Josh is resting. Please try again in a minute.' }); return;
    }
    count++; active++;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadlineMs);
    const disconnected = () => { if (!response.writableEnded) controller.abort(); };
    response.once('close', disconnected);
    let stage = 'archive';
    try {
      const body = await readQuestion(request, controller.signal, /^application\/json(?:;|$)/i.test(type) ? 2048 : 1024);
      let question = body, seen = [];
      if (/^application\/json(?:;|$)/i.test(type)) {
        let payload;
        try { payload = JSON.parse(body); }
        catch { throw new JoshError(400, 'Invalid Josh request.'); }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new JoshError(400, 'Invalid Josh request.');
        question = payload.question; seen = payload.seen;
      }
      const reply = joshReply(question, seen);
      const remembered = archive.loadJosh(reply.message);
      if (remembered) { send(200, { ...remembered, adviceId: reply.adviceId }); return; }
      stage = 'generation';
      const art = await render(reply.message, controller.signal);
      if (typeof art !== 'string' || !art.includes(reply.word)) throw new Error('cowsay did not preserve the requested word.');
      stage = 'archive';
      archive.saveJosh({ ...reply, art });
      send(200, { ...reply, art });
    } catch (error) {
      if (controller.signal.aborted) {
        response.setHeader('Connection', 'close'); send(504, { error: 'Josh took too long to answer. Please try again.' });
      } else if (error instanceof JoshError) send(error.status, { error: error.message });
      else {
        console.error(`Josh ${stage} failed:`, error.message);
        send(503, { error: stage === 'archive' ? 'Josh could not save his message collection. Please try again later.' :
          'Josh is unavailable. The server needs working Perl and cowsay files. Please try again later.' });
      }
    } finally {
      clearTimeout(timer); response.off('close', disconnected); active--; request.resume();
    }
  };
}
