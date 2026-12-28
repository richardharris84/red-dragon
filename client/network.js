import { VERSION } from '../shared/content.js';
import { CELL } from '../shared/content.js';
import { unpackFog } from '../shared/fog.js';

const STORAGE = 'red-dragon-session-v1';

export class Connection {
  constructor(onMessage, onStatus, onError) {
    this.onMessage = onMessage; this.onStatus = onStatus; this.onError = onError;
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
        if (value.type === 'state' && value.state?.map) {
          try {
            value.state.fog = unpackFog(value.state.fogPacked, value.state.map.width / CELL * (value.state.map.height / CELL));
          } catch {
            this.onError('The server sent invalid map visibility data.'); socket.close(); return;
          }
        }
        if (value.type === 'hello') {
          this.features = Array.isArray(value.features) ? value.features : [];
          if (this.features.includes('races-v1')) this.send({ type: 'clientFeatures', races: true, fantasyMap: this.features.includes('fantasy-map-v1') });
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
          this.send({ type: 'synced', tick: value.state.tick, ...(this.features.includes('fog-rle-v1') ? { fogRle: true } : {}) });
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
