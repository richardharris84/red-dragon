import Database from 'better-sqlite3';
import { parentPort, workerData } from 'node:worker_threads';
import { VERSION } from '../shared/content.js';
import { recordDurableMetrics } from './match-metrics.js';
import { serializeRoom } from './store.js';

const db = new Database(workerData.path);
db.pragma('synchronous = FULL');
const store = { db, transaction: fn => db.transaction(fn)() };
const update = db.prepare(`UPDATE rooms SET data = ?, updated_at = ?
  WHERE code = ? AND match_version = ? AND json_extract(data, '$.checkpointRevision') = ?`);

parentPort.postMessage({ type: 'ready' });
parentPort.on('message', message => {
  if (message.type === 'close') {
    db.close();
    parentPort.close();
    return;
  }
  try {
    const written = store.transaction(() => {
      const data = serializeRoom(message.room, message.revision);
      const result = update.run(data, new Date().toISOString(), message.room.code, VERSION, message.revision);
      if (result.changes && message.eventDay) recordDurableMetrics(store, message.metrics, message.eventDay);
      return result.changes === 1;
    });
    parentPort.postMessage({ id: message.id, written });
  } catch (error) {
    parentPort.postMessage({ id: message.id, error: error.message });
  }
});
