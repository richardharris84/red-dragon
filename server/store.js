import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { VERSION, CELL, MAX_HUMANS, HUMAN_LOBBY_SLOTS } from '../shared/content.js';
import { MAX_WORLD_SIZE } from '../shared/islands.js';
import { ExplorationGrid } from './exploration-grid.js';
const joshSeeds = JSON.parse(readFileSync(new URL('./josh-seeds.json', import.meta.url), 'utf8'));
const DATABASE_VERSION = 4;
const LOBBY_FILTER = `match_version = ? AND json_extract(data, '$.status') = 'lobby'
  AND COALESCE(json_type(data, '$.game'), 'null') = 'null'`;
const EXPIRED_LOBBY_FILTER = `${LOBBY_FILTER} AND json_type(data, '$.emptySince') = 'integer'
  AND json_extract(data, '$.emptySince') BETWEEN 0 AND ?`;

export class RetiredMatchError extends Error {
  constructor() {
    super('This match was retired by the island redesign. Its saved record has been preserved.');
    this.name = 'RetiredMatchError';
  }
}

function explorationLength(game) {
  const { width, height } = game.map;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < CELL || height < CELL ||
      width > MAX_WORLD_SIZE || height > MAX_WORLD_SIZE || width % CELL || height % CELL)
    throw new Error('Invalid saved map dimensions.');
  return width / CELL * (height / CELL);
}
function encodeExploration(game) {
  const length = explorationLength(game);
  if (!Array.isArray(game.explored) || game.explored.length !== game.players.length)
    throw new Error('Invalid saved exploration grids.');
  return game.explored.map(grid => {
    if ((!Array.isArray(grid) && !(grid instanceof Uint8Array)) || grid.length !== length) throw new Error('Invalid saved exploration grid length.');
    const bytes = Buffer.alloc(Math.ceil(length / 8));
    for (let i = 0; i < length; i++) {
      if (grid[i] !== 0 && grid[i] !== 1) throw new Error('Invalid saved exploration value.');
      if (grid[i]) bytes[i >> 3] |= 1 << (i & 7);
    }
    return bytes.toString('base64');
  });
}
function decodeExploration(game) {
  const length = explorationLength(game), packed = game.exploredPacked;
  if (!Array.isArray(packed) || packed.length !== game.players.length) throw new Error('Invalid packed exploration grids.');
  game.explored = packed.map(value => {
    if (typeof value !== 'string') throw new Error('Invalid packed exploration grid.');
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length !== Math.ceil(length / 8) || bytes.toString('base64') !== value)
      throw new Error('Invalid packed exploration grid length.');
    if (length % 8 && (bytes.at(-1) >> (length % 8))) throw new Error('Invalid packed exploration padding.');
    return ExplorationGrid.from({ length }, (_, i) => (bytes[i >> 3] >> (i & 7)) & 1);
  });
  delete game.exploredPacked;
}

export function serializeRoom(room, revision) {
  if (room.version !== VERSION || (room.game && room.game.version !== VERSION)) throw new Error('Cannot save a match with an incompatible version.');
  let data = { ...room, checkpointRevision: revision };
  if (room.game?.map) {
    const game = { ...room.game, exploredPacked: encodeExploration(room.game) };
    delete game.explored;
    data = { ...data, game };
  } else if (room.game?.explored?.some(grid => grid instanceof Uint8Array)) {
    data.game = { ...room.game, explored: room.game.explored.map(grid => Array.from(grid)) };
  }
  return JSON.stringify(data);
}

export class MatchStore {
  constructor(path, maxRooms = 100) {
    this.path = path;
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path);
    this.db.pragma('journal_mode = WAL');
    this.db.pragma('synchronous = FULL');
    const version = this.db.pragma('user_version', { simple: true });
    if (![0, 1, 2, 3, DATABASE_VERSION].includes(version)) {
      this.db.close();
      throw new Error(`Unsupported database version ${version}; restore a compatible server or migrate the database.`);
    }
    try {
      this.db.transaction(() => {
        if (version === 0) {
          this.db.exec('CREATE TABLE IF NOT EXISTS rooms (code TEXT PRIMARY KEY, data TEXT NOT NULL, updated_at TEXT NOT NULL, match_version INTEGER NOT NULL)');
        } else if (version === 1) {
          this.db.exec('ALTER TABLE rooms ADD COLUMN match_version INTEGER');
          const update = this.db.prepare('UPDATE rooms SET match_version = ? WHERE code = ?');
          const next = this.db.prepare('SELECT code, data FROM rooms WHERE match_version IS NULL LIMIT 1');
          let row;
          while ((row = next.get())) {
            const room = JSON.parse(row.data);
            if (!Number.isInteger(room.version) || room.version < 1) throw new Error(`Invalid saved match version for room ${row.code}.`);
            update.run(room.version, row.code);
          }
          this.db.prepare('DELETE FROM rooms WHERE match_version < ?').run(VERSION);
        }
        if (!this.db.pragma('table_info(rooms)').some(column => column.name === 'match_version'))
          throw new Error('Unrecognized rooms schema; the database was not changed.');
        this.db.exec('CREATE TABLE IF NOT EXISTS josh_messages (message TEXT PRIMARY KEY, word TEXT NOT NULL, art TEXT NOT NULL, created_at TEXT NOT NULL)');
        if (version === 3) {
          this.db.exec('ALTER TABLE match_metrics_outbox ADD COLUMN event_day TEXT; UPDATE match_metrics_outbox SET sealed = 1;');
        }
        this.db.exec(`CREATE TABLE IF NOT EXISTS match_metrics_outbox (
          id TEXT PRIMARY KEY, payload TEXT NOT NULL, sealed INTEGER NOT NULL CHECK (sealed IN (0, 1)),
          event_day TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS match_metrics_one_open ON match_metrics_outbox(sealed) WHERE sealed = 0;`);
        for (const reply of joshSeeds) this.saveJosh(reply);
        this.db.exec(`CREATE TABLE IF NOT EXISTS x_post_attempts (
          day TEXT NOT NULL, fingerprint TEXT NOT NULL, PRIMARY KEY (day, fingerprint)
        );
        CREATE TABLE IF NOT EXISTS x_post_clock (
          id INTEGER PRIMARY KEY CHECK (id = 1), day TEXT NOT NULL
        );`);
        this.db.pragma(`user_version = ${DATABASE_VERSION}`);
      })();
    } catch (error) {
      this.db.close();
      throw error;
    }
    this.maxRooms = maxRooms;
  }
  hasCapacity() { return this.db.prepare('SELECT COUNT(*) AS count FROM rooms WHERE match_version = ?').get(VERSION).count < this.maxRooms; }
  transaction(fn) { return this.db.transaction(fn)(); }
  reserveXPost(day, fingerprint) {
    return this.transaction(() => {
      const previous = this.db.prepare('SELECT day FROM x_post_clock WHERE id = 1').get()?.day;
      if (previous && day < previous) return 'clock moved backwards; skipped';
      this.db.prepare('INSERT INTO x_post_clock (id, day) VALUES (1, ?) ON CONFLICT(id) DO UPDATE SET day = excluded.day').run(day);
      this.db.prepare('DELETE FROM x_post_attempts WHERE day < ?').run(day);
      if (this.db.prepare('SELECT 1 FROM x_post_attempts WHERE day = ? AND fingerprint = ?').get(day, fingerprint))
        return 'duplicate content; skipped';
      if (this.db.prepare('SELECT COUNT(*) AS count FROM x_post_attempts WHERE day = ?').get(day).count >= 20)
        return 'daily attempt cap; skipped';
      this.db.prepare('INSERT INTO x_post_attempts (day, fingerprint) VALUES (?, ?)').run(day, fingerprint);
      return 'reserved';
    });
  }
  initializeEmptyLobbies(now) {
    this.db.prepare(`UPDATE rooms SET data = json_set(data, '$.emptySince', CAST(? AS INTEGER))
      WHERE ${LOBBY_FILTER} AND COALESCE(json_type(data, '$.emptySince'), 'null') = 'null'`).run(now, VERSION);
  }
  expiredLobbies(cutoff) {
    return this.db.prepare(`SELECT code FROM rooms WHERE ${EXPIRED_LOBBY_FILTER}`).all(VERSION, cutoff).map(row => row.code);
  }
  deleteExpiredLobby(code, cutoff) {
    return this.db.prepare(`DELETE FROM rooms WHERE code = ? AND ${EXPIRED_LOBBY_FILTER}`).run(code, VERSION, cutoff).changes === 1;
  }
  listLobbies() {
    return this.db.prepare(`SELECT code,
      COALESCE(json_extract(data, '$.roomName'), json_extract(data, '$.slots[0].name') || '''s room') AS name,
      json_extract(data, '$.slots[0].name') AS host,
      json_type(data, '$.passwordHash') IS NOT NULL AS protected,
      COALESCE(json_extract(data, '$.multi'), 0) AS multi,
      (SELECT count(*) FROM json_each(rooms.data, '$.slots') WHERE json_extract(value, '$.controller') = 'human') AS humans,
      CASE WHEN json_extract(data, '$.multi') THEN
        MIN(${MAX_HUMANS}, (SELECT count(*) FROM json_each(rooms.data, '$.slots')
          WHERE (CAST(key AS INTEGER) < ${HUMAN_LOBBY_SLOTS} AND json_extract(value, '$.controller') = 'human')
            OR (CAST(key AS INTEGER) < ${MAX_HUMANS} AND json_extract(value, '$.controller') = 'open')))
      ELSE json_array_length(data, '$.slots') END AS capacity
      FROM rooms WHERE match_version = ? AND json_extract(data, '$.status') = 'lobby'
      ORDER BY updated_at DESC LIMIT 100`).all(VERSION).map(row => ({ ...row, protected: Boolean(row.protected), multi: Boolean(row.multi) }));
  }
  exists(code) { return Boolean(this.db.prepare('SELECT 1 FROM rooms WHERE code = ?').get(code)); }
  save(room) {
    const existing = this.db.prepare('SELECT match_version FROM rooms WHERE code = ?').get(room.code);
    if (existing && existing.match_version !== VERSION) throw new RetiredMatchError();
    if (!this.exists(room.code) && !this.hasCapacity()) throw new Error('Match storage is full. Ask the operator to increase capacity; no saved games were deleted.');
    const revision = randomUUID(), data = serializeRoom(room, revision);
    this.db.prepare('INSERT INTO rooms (code, data, updated_at, match_version) VALUES (?, ?, ?, ?) ON CONFLICT(code) DO UPDATE SET data=excluded.data, updated_at=excluded.updated_at')
      .run(room.code, data, new Date().toISOString(), VERSION);
    return revision;
  }
  load(code) {
    const row = this.db.prepare('SELECT data, match_version FROM rooms WHERE code = ?').get(code);
    if (!row) return null;
    if (row.match_version !== VERSION) throw new RetiredMatchError();
    const room = JSON.parse(row.data);
    delete room.checkpointRevision;
    if (room.version !== VERSION || (room.game && room.game.version !== VERSION))
      throw new Error('This saved match requires a different server version. It has not been reset.');
    if (room.game && 'exploredPacked' in room.game) decodeExploration(room.game);
    else if (room.game?.explored) {
      if (!Array.isArray(room.game.explored)) throw new Error('Invalid saved exploration grids.');
      room.game.explored = room.game.explored.map(grid => {
        if (!Array.isArray(grid) || grid.some(value => value !== 0 && value !== 1))
          throw new Error('Invalid saved exploration grid.');
        return ExplorationGrid.from(grid);
      });
    }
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
