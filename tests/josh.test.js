import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createJoshHandler, joshReply, renderDragon } from '../server/josh.js';
import { MatchStore } from '../server/store.js';
import { askJosh, displayJoshReply } from '../client/josh.js';

const servers = [], archives = [], dirs = [], origin = 'http://localhost:5173';
afterEach(async () => {
  vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals();
  for (const server of servers.splice(0)) {
    const closed = once(server, 'close'); server.close(); server.closeIdleConnections(); await closed;
  }
  for (const archive of archives.splice(0)) archive.close();
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
async function endpoint(options) {
  const archive = new MatchStore(':memory:'); archives.push(archive);
  const handler = createJoshHandler([origin], { archive, ...options });
  const server = createServer((request, response) => { void handler(request, response); });
  servers.push(server); server.listen(0, '127.0.0.1'); await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}/ask-josh`;
}
const request = (url, body, extra = {}) => fetch(url, {
  method: 'POST', headers: { Origin: origin, 'Content-Type': 'text/plain' }, body, ...extra,
});
describe('Josh and original cowsay', () => {
  it('preserves requested words, Unicode and long words in actual cowsay output within ten seconds', async () => {
    const questions = ['How do I gather gold?', 'Tell me about dragons', 'Why is victory hard?', 'café', 'a'.repeat(240)];
    const replies = questions.map(question => joshReply(question)), start = performance.now();
    const art = await renderDragon(replies.map(reply => reply.message).join('\n'), AbortSignal.timeout(8000));
    for (const [i, reply] of replies.entries()) {
      expect(questions[i]).toContain(reply.word);
      expect(reply.message).toContain(reply.word);
      expect(art).toContain(reply.word);
    }
    expect(art).toContain('/0  0');
    expect(performance.now() - start).toBeLessThan(10000);
  });
  it.each(['', '???', '\u001b[31mhello', 'a'.repeat(241), null])('rejects invalid questions: %s', question => {
    expect(() => joshReply(question)).toThrow();
  });
  it('uses relevant unseen answers first, then all other answers before repeating', () => {
    const seen = [], messages = new Set();
    for (let i = 0; i < 100; i++) {
      const reply = joshReply('gold', seen);
      expect(messages.has(displayJoshReply(reply))).toBe(false);
      if (i < 10) expect(reply.adviceId).toBeLessThan(10);
      messages.add(displayJoshReply(reply)); seen.push(reply.adviceId);
    }
    expect(messages.size).toBe(100);
    expect(seen).toContain(joshReply('gold', seen).adviceId);
    expect(() => joshReply('gold', [1000])).toThrow('history');
  });
  it('serves real dragon output with exact-origin CORS and rejects oversized or disallowed requests', async () => {
    const url = await endpoint();
    const response = await request(url, 'How do I gather gold?');
    expect(response.status).toBe(200);
    expect(response.headers.get('access-control-allow-origin')).toBe(origin);
    expect((await response.json()).art).toContain('gold');
    expect((await request(url, 'a'.repeat(1025))).status).toBe(413);
    expect((await request(url, 'hello', { headers: { Origin: 'https://untrusted.example', 'Content-Type': 'text/plain' } })).status).toBe(403);
    expect((await request(url, 'hello', { method: 'GET', body: undefined })).status).toBe(405);
    const preflight = await fetch(url, { method: 'OPTIONS', headers: { Origin: origin } });
    expect(preflight.status).toBe(204);
  });
  it('bounds concurrent subprocesses and cancels generation at the server deadline', async () => {
    const render = vi.fn((_message, signal) => new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })));
    const url = await endpoint({ render, deadlineMs: 1000 });
    const first = request(url, 'uniquephraseone'), second = request(url, 'uniquephrasetwo');
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    expect((await request(url, 'dragons')).status).toBe(429);
    expect((await first).status).toBe(504);
    expect((await second).status).toBe(504);
  });
  it('reports a cowsay failure rather than substituting a fake dragon reply', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const url = await endpoint({ render: async () => { throw new Error('No Perl'); } });
    const response = await request(url, 'unknownphrase');
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: expect.stringContaining('Perl and cowsay') });
    expect(console.error).toHaveBeenCalled();
  });
  it('starts with 100 distinct complete cowsay messages and retains new complete replies across restart without duplicates', () => {
    const seeds = JSON.parse(readFileSync(new URL('../server/josh-seeds.json', import.meta.url), 'utf8'));
    expect(seeds).toHaveLength(100);
    expect(new Set(seeds.map(reply => reply.message)).size).toBe(100);
    expect(seeds.every(reply => reply.message.includes(reply.word) && reply.art.includes(reply.word) && reply.art.includes('/0  0'))).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), 'josh-archive-')); dirs.push(dir);
    const path = join(dir, 'archive.sqlite');
    const first = new MatchStore(path);
    const fresh = { word: 'harbor', message: 'A new harbor reply', art: '< A new harbor reply >\n dragon' };
    first.saveJosh(fresh); first.saveJosh(fresh); first.close();
    const restored = new MatchStore(path); archives.push(restored);
    expect(restored.loadJosh(fresh.message)).toEqual(fresh);
    expect(restored.db.prepare('SELECT COUNT(*) AS count FROM josh_messages').get().count).toBe(101);
  });
  it('reuses archived replies and refuses success when a new message cannot be recorded', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const saved = new Map(), render = vi.fn(async message => `< ${message} > dragon`);
    const archive = { loadJosh: message => saved.get(message), saveJosh: reply => saved.set(reply.message, reply) };
    const url = await endpoint({ archive, render });
    const first = await request(url, 'harbor');
    expect(first.status).toBe(200);
    const reply = await first.json();
    expect((await request(url, 'harbor')).status).toBe(200);
    expect(saved.get(reply.message)).toEqual(reply);
    expect(render).toHaveBeenCalledTimes(1);
    archive.saveJosh = () => { throw new Error('Disk full'); };
    const failed = await request(url, 'newharbor');
    expect(failed.status).toBe(503);
    expect((await failed.json()).error).toContain('save his message collection');
    expect(saved.size).toBe(1);
  });
});
describe('Josh client deadline', () => {
  it('displays the question word when the advice does not already contain it', () => {
    const reply = { word: 'gold', message: 'About "gold": Protect your workers.' };
    expect(displayJoshReply(reply)).toBe("Here's a thought on gold: Protect your workers.");
    expect(reply.message).toBe('About "gold": Protect your workers.');
    expect(displayJoshReply({ word: 'gold', message: 'About "gold": Guard your gold.' })).toBe('Guard your gold.');
    expect(displayJoshReply({ word: 'gold', message: 'About "gold": Golden armor shines.' })).toBe("Here's a thought on gold: Golden armor shines.");
    expect(displayJoshReply({ word: 'café', message: 'About "café": A CAFÉ is pleasant.' })).toBe('A CAFÉ is pleasant.');
  });
  it('uses the game server over HTTPS and surfaces rejected or incomplete replies', async () => {
    const mock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ word: 'gold', message: 'gold advice', art: 'gold dragon', adviceId: 1 })));
    vi.stubGlobal('fetch', mock);
    expect((await askJosh('wss://game.example/ws?secret=ignored', 'gold')).word).toBe('gold');
    expect(mock.mock.calls[0][0].href).toBe('https://game.example/ask-josh');
    expect(JSON.parse(mock.mock.calls[0][1].body)).toEqual({ question: 'gold', seen: [] });
    mock.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'Josh is resting.' }), { status: 429 }));
    await expect(askJosh('ws://localhost/ws', 'gold')).rejects.toThrow('resting');
    mock.mockResolvedValueOnce(new Response(JSON.stringify({ word: 'gold', message: 'gold', art: 'missing requested word' })));
    await expect(askJosh('ws://localhost/ws', 'gold')).rejects.toThrow('incomplete');
  });
  it('aborts a stalled request at ten seconds, not later, and supports cancellation', async () => {
    vi.useFakeTimers();
    let activeSignal;
    vi.stubGlobal('fetch', (_url, { signal }) => {
      activeSignal = signal;
      return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    });
    const pending = askJosh('wss://game.example/ws', 'gold');
    const rejection = expect(pending).rejects.toMatchObject({ name: 'TimeoutError' });
    await vi.advanceTimersByTimeAsync(9999);
    expect(activeSignal.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(activeSignal.aborted).toBe(true);
    await rejection;
    const cancel = new AbortController(), cancelled = askJosh('wss://game.example/ws', 'gold', cancel.signal);
    const cancelledRejection = expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    cancel.abort(); await cancelledRejection;
    expect(vi.getTimerCount()).toBe(0);
  });
});
