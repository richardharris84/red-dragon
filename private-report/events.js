// The synthetic storage function is not used by the collector.
import { RETENTION_MS } from './retention.js';

const TYPES = new Set([
  'visit', 'room_created', 'room_joined', 'room_exited', 'disconnected',
  'match_started', 'match_ended',
]);
export const COLUMNS = [
  'id', 'schema_version', 'occurred_at_ms', 'event_type', 'ip', 'visit_id', 'room_id', 'match_id',
  'commander', 'map', 'mode', 'outcome', 'player_count', 'computer_count',
  'duration_ms', 'units_completed', 'buildings_completed',
];
const OPTIONAL_TEXT = {
  ip: 45, visit_id: 128, room_id: 128, match_id: 128,
  commander: 100, map: 100, mode: 100, outcome: 100,
};
const OPTIONAL_NUMBERS = {
  player_count: 1000, computer_count: 1000,
  duration_ms: 365 * 24 * 60 * 60 * 1000,
  units_completed: 1_000_000_000, buildings_completed: 1_000_000_000,
};

export class ReportEventValidationError extends Error {}

export function normalizeEvent(event, now) {
  if (!event || typeof event !== 'object' || Array.isArray(event) ||
      Object.keys(event).some(key => !COLUMNS.includes(key)) ||
      !Number.isSafeInteger(now) || now < 0 ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(event.id) ||
      event.schema_version !== 1 || !TYPES.has(event.event_type) ||
      !Number.isSafeInteger(event.occurred_at_ms) || event.occurred_at_ms < Math.max(0, now - RETENTION_MS) ||
      event.occurred_at_ms > now) throw new ReportEventValidationError('Invalid or expired report event');
  for (const [key, limit] of Object.entries(OPTIONAL_TEXT)) {
    const value = event[key];
    if (value != null && (typeof value !== 'string' || value.length < 1 ||
        value.length > limit || Array.from(value).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)))
      throw new ReportEventValidationError(`Invalid report event field: ${key}`);
  }
  for (const [key, limit] of Object.entries(OPTIONAL_NUMBERS)) {
    const value = event[key];
    if (value != null && (!Number.isSafeInteger(value) || value < 0 || value > limit))
      throw new ReportEventValidationError(`Invalid report event field: ${key}`);
  }
  if (event.event_type === 'visit' && !event.visit_id) throw new ReportEventValidationError('Visit ID is required');
  if (event.event_type !== 'visit' && !event.room_id) throw new ReportEventValidationError('Room ID is required');
  if (event.event_type.startsWith('match_') && !event.match_id) throw new ReportEventValidationError('Match ID is required');
  return Object.fromEntries(COLUMNS.map(key => [key, event[key] ?? null]));
}

export async function storeSyntheticEvent(db, event, now = Date.now()) {
  const record = normalizeEvent(event, now);
  const placeholders = COLUMNS.map(() => '?').join(', ');
  const result = await db.batch([
    db.prepare(`INSERT INTO report_events (${COLUMNS.join(', ')})
      SELECT ${placeholders} FROM report_retention
      WHERE singleton = 1 AND ? >= cutoff_ms
      ON CONFLICT(id) DO NOTHING`).bind(...COLUMNS.map(key => record[key]), record.occurred_at_ms),
    db.prepare(`SELECT ${COLUMNS.join(', ')} FROM report_events WHERE id = ?`).bind(record.id),
    db.prepare('SELECT cutoff_ms FROM report_retention WHERE singleton = 1').bind(),
  ]);
  if (result.length !== 3 || !result.every(item => item.success) ||
      ![0, 1].includes(result[0].meta?.changes) ||
      !Array.isArray(result[1].results) || !Array.isArray(result[2].results))
    throw new Error('Report event storage failed');
  const watermark = result[2].results[0]?.cutoff_ms;
  if (!Number.isSafeInteger(watermark) || watermark < 0 || record.occurred_at_ms < watermark)
    throw new Error('Report event rejected by retention watermark or watermark missing');
  const saved = result[1].results[0];
  if (!saved) throw new Error('Report event rejected by retention watermark or watermark missing');
  if (COLUMNS.some(key => saved[key] !== record[key])) throw new Error('Report event ID conflicts with existing event');
  return result[0].meta.changes === 1 ? 'stored' : 'duplicate';
}
