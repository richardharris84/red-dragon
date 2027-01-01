import { VERSION } from '../shared/content.js';
import { CELL } from '../shared/content.js';
import { unpackFog } from '../shared/fog.js';
import { mergeSnapshot } from '../shared/state-delta.js';

const STORAGE = 'red-dragon-session-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET = /^[0-9a-f]{64}$/;

export class Connection {
  constructor(onMessage, onStatus, onError) {
    this.onMessage = onMessage; this.onStatus = onStatus; this.onError = onError;
    this.stateBaseline = null;
    this.socket = null; this.session = null; this.seq = 0; this.retry = 0; this.generation = 0; this.suspended = false;
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE) || 'null');
      if (saved && (typeof saved.server !== 'string' || typeof saved.code !== 'string' || typeof saved.token !== 'string')) throw new Error('Invalid saved session.');
      this.session = saved;
    }
    catch { onError('Saved reconnect data could not be read. Keep local browser data enabled for recovery.'); }
  }
  remember() {
    try {
      if (this.session) localStorage.setItem(STORAGE, JSON.stringify(this.session));
      else localStorage.removeItem(STORAGE);
    } catch { this.onError('Browser storage is unavailable. Reconnection after closing this tab may not be possible.'); }
  }
  async open(url) {
    this.features = [];
    this.privateSent = null;
    this.stateBaseline = null;
    clearTimeout(this.retryTimer);
    let parsed;
    try { parsed = new URL(url); }
    catch { throw new Error('Enter a valid ws:// or wss:// game server URL.'); }
    if (!['ws:', 'wss:'].includes(parsed.protocol)) throw new Error('Game server URL must use ws:// or wss://.');
    if (location.protocol === 'https:' && parsed.protocol !== 'wss:') throw new Error('An HTTPS site must connect to a secure wss:// game server.');
    if (this.socket) { this.socket.onclose = null; this.socket.close(); }
    const generation = ++this.generation;
    this.url = parsed.href;
    this.onStatus('Connecting', false);
    const socket = new WebSocket(this.url);
    this.socket = socket;
    await new Promise((resolve, reject) => {
      let greeted = false;
      const timeout = setTimeout(() => { socket.close(); reject(new Error('Server connection timed out. Check that the game server is running.')); }, 10000);
      socket.onopen = () => {
        if (generation !== this.generation) { socket.close(); reject(new Error('Connection superseded.')); return; }
      };
      socket.onerror = () => { clearTimeout(timeout); reject(new Error('Cannot reach the game server. Start it locally or check the configured WSS address.')); };
      socket.onmessage = event => {
        if (generation !== this.generation) return;
        let value;
        try { value = JSON.parse(event.data); }
        catch { this.onError('The server sent an unreadable response.'); return; }
        if (value.type === 'hello' && value.version !== VERSION) {
          const error = new Error('Client/server versions differ. Reload after the operator updates both services.');
          clearTimeout(timeout); reject(error); this.onError(error.message); socket.close(); return;
        }
        if (value.type === 'state' && value.delta) {
          if (!this.stateBaseline) {
            this.onError('The server sent a state delta before a full snapshot.');
            socket.close();
            return;
          }
          value.state = mergeSnapshot(this.stateBaseline, value.state);
        }
        if (value.type === 'state' && !value.delta) this.stateBaseline = value.state ? JSON.parse(JSON.stringify(value.state)) : null;
        if (value.type === 'state' && value.state?.map) {
          try {
            value.state.fog = unpackFog(value.state.fogPacked, value.state.map.width / CELL * (value.state.map.height / CELL));
          } catch {
            this.onError('The server sent invalid map visibility data.'); socket.close(); return;
          }
        }
        if (value.type === 'state' && value.state) this.stateBaseline = JSON.parse(JSON.stringify(value.state));
        if (value.type === 'hello') {
          this.features = Array.isArray(value.features) ? value.features : [];
          if (this.features.includes('races-v1')) this.send({ type: 'clientFeatures', races: true, fantasyMap: this.features.includes('fantasy-map-v1') });
          this.syncPrivateAnalytics();
          clearTimeout(timeout); greeted = true; this.retry = 0; this.onStatus('Connected', true); resolve();
        }
        if (value.type === 'session') {
          this.seq = value.seq;
          this.session = { code: value.code, token: value.token, server: this.url };
          this.remember();
        }
        if (value.type === 'abandoned' || value.type === 'left') { this.session = null; this.remember(); }
        if (value.type === 'error') {
          this.onError(value.message);
          if (['INVALID_SESSION', 'RETIRED_MATCH', 'INTERRUPTED_MATCH'].includes(value.code)) { this.blocked = true; clearTimeout(this.retryTimer); }
          if (value.code === 'SLOT_BUSY') this.scheduleRetry();
        }
        this.onMessage(value);
        if (value.type === 'state' && value.needsSync)
          this.send({ type: 'synced', tick: value.state.tick,
            ...(this.features.includes('fog-rle-v1') ? { fogRle: true } : {}),
            ...(this.features.includes('state-delta-v1') ? { stateDelta: true } : {}) });
      };
      socket.onclose = () => {
        clearTimeout(timeout);
        if (generation !== this.generation) return;
        if (!greeted) reject(new Error('The server closed the connection before it was ready.'));
        this.onStatus('Disconnected — match may continue', false);
        this.scheduleRetry();
      };
    });
  }
  send(message) {
    if (this.socket?.readyState !== WebSocket.OPEN) { this.onError('Not connected. Your match may have ended if everyone disconnected.'); return false; }
    this.socket.send(JSON.stringify(message)); return true;
  }
  async enterRoom(message, { trustedServer, getToken, signal } = {}) {
    if (!['create', 'join'].includes(message.type)) throw new Error('Unsupported room admission request.');
    const socket = this.socket, generation = this.generation;
    if (this.features?.includes('turnstile-v1')) {
      if (!trustedServer || this.url !== new URL(trustedServer).href) {
        throw new Error('Bot verification is not configured for this game server. Use the configured server.');
      }
      const verificationToken = await getToken(message.type);
      message = { ...message, verificationToken };
    }
    if (signal?.aborted) throw new Error('Bot verification cancelled.');
    if (socket !== this.socket || generation !== this.generation || socket?.readyState !== WebSocket.OPEN) {
      throw new Error('The connection changed. Please try creating or joining the room again.');
    }
    return this.send(message);
  }
  configurePrivateAnalytics(trustedUrl, getSubject) {
    if (!trustedUrl) return;
    const parsed = new URL(trustedUrl);
    if (parsed.protocol !== 'wss:' || parsed.username || parsed.password || parsed.search || parsed.hash ||
        parsed.pathname !== '/ws' || typeof getSubject !== 'function')
      throw new Error('Private game analytics needs an exact trusted WSS /ws server URL.');
    this.privateServer = parsed.href;
    this.getPrivateSubject = getSubject;
    this.syncPrivateAnalytics();
  }
  syncPrivateAnalytics() {
    if (!this.privateServer || this.url !== this.privateServer ||
        !this.features?.includes('private-game-analytics-v1') || this.socket?.readyState !== WebSocket.OPEN) return;
    let subject;
    try {
      const value = this.getPrivateSubject();
      if (value && (!UUID.test(value.subject_id) || !SECRET.test(value.game_secret)))
        throw new Error('Invalid private analytics credential.');
      subject = value ? { subject_id: value.subject_id, game_secret: value.game_secret } : null;
    } catch {
      subject = null;
      this.onError('Private game analytics choices could not be read; stopping reporting could not be confirmed.');
    }
    const serialized = subject ? JSON.stringify(subject) : null;
    if (serialized === this.privateSent) return;
    try {
      this.socket.send(JSON.stringify({ type: 'privateAnalytics', subject }));
      this.privateSent = serialized;
    } catch {
      if (!subject && this.privateSent) this.socket.close();
      this.onError('Private game analytics could not update the game server.');
    }
  }
  command(command) { return this.send({ type: 'command', seq: ++this.seq, command }); }
  scheduleRetry() {
    clearTimeout(this.retryTimer);
    if (!this.session || this.suspended || this.blocked) return;
    this.retryTimer = setTimeout(() => this.reconnect().catch(error => this.onError(error.message)), Math.min(15000, 1500 * 2 ** this.retry++));
  }
  suspend() {
    this.suspended = true; clearTimeout(this.retryTimer);
    this.socket?.close(1000, 'Player temporarily unavailable');
  }
  forget() {
    this.session = null; this.blocked = false; clearTimeout(this.retryTimer);
    this.socket?.close(); this.remember();
  }
  ensureConnected() {
    if (!this.session) return Promise.resolve();
    if (!this.suspended && this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    return this.reconnect();
  }
  async reconnect() {
    if (!this.session) throw new Error('No reconnect key is saved in this browser.');
    if (this.rejoining) return this.rejoining;
    this.suspended = false; this.blocked = false;
    const saved = this.session;
    this.rejoining = (async () => {
      await this.open(saved.server);
      this.send({ type: 'resume', code: saved.code, token: saved.token });
    })();
    try { await this.rejoining; }
    finally { this.rejoining = null; }
  }
}
