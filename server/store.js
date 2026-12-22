import Database from 'better-sqlite3';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { VERSION } from '../shared/content.js';
const joshSeeds = JSON.parse(readFileSync(new URL('./josh-seeds.json', import.meta.url), 'utf8'));

export class MatchStore {
  constructor(path, maxRooms = 100) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    const version = this.db.pragma('user_version', { simple: true });
    if (version !== 0 && version !== VERSION) {
      this.db.close();
      throw new Error(`Unsupported database version ${version}; restore a compatible server or migrate the database.`);
    }
    this.db.exec('CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL)');
    this.db.exec('CREATE TABLE IF NOT EXISTS josh_messages (message TEXT PRIMARY KEY, word TEXT NOT NULL, art TEXT NOT NULL, created_at TEXT NOT NULL)');
    this.db.transaction(() => { for (const reply of joshSeeds) this.saveJosh(reply); })();
    this.db.pragma(`user_version = ${VERSION}`);
    this.maxRooms = maxRooms;
  }
  hasCapacity() { return this.db.prepare('SELECT COUNT(*) AS count FROM rooms').get().count < this.maxRooms; }
  exists(code) { return Boolean(this.db.prepare('SELECT 1 FROM rooms WHERE code = ?').get(code)); }
  save(room) {
    if (!this.exists(room.code) && !this.hasCapacity()) throw new Error('Match storage is full. Ask the operator to increase capacity; no saved games were deleted.');
    this.db.prepare('INSERT INTO rooms (code, data, updated_at) VALUES (?, ?, ?) ON CONFLICT(code) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at')
      .run(room.code, JSON.stringify(room), new Date().toISOString());
  }
  load(code) {
    const row = this.db.prepare('SELECT data FROM rooms WHERE code = ?').get(code);
    if (!row) return null;
    const room = JSON.parse(row.data);
    if (room.version !== VERSION || (room.game && room.game.version !== VERSION))
      throw new Error('This saved match requires a different server version. It has not been reset.');
    return room;
  }
  delete(code) { this.db.prepare('DELETE FROM rooms WHERE code = ?').run(code); }
  loadJosh(message) { return this.db.prepare('SELECT word, message, art FROM josh_messages WHERE message = ?').get(message); }
  saveJosh({ word, message, art }) {
    this.db.prepare('INSERT INTO josh_messages (word, message, art, created_at) VALUES (?, ?, ?, ?) ON CONFLICT(message) DO NOTHING')
      .run(word, message, art, new Date().toISOString());
  }
  close() { this.db.close(); }
}
