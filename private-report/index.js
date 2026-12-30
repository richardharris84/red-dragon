import { RETENTION_MS } from './retention.js';
const WINDOWS = { '24h': 24, '72h': 72, '7d': 168, '30d': 720 };
const PAGE_SIZE = 100;
const FIELDS = [
  'occurred_at_ms', 'event_type', 'ip', 'visit_id', 'room_id', 'match_id',
  'commander', 'map', 'mode', 'outcome', 'player_count', 'computer_count',
  'duration_ms', 'units_completed', 'buildings_completed',
];

const escapeHtml = value => String(value)
  .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  .replaceAll('"', '&quot;').replaceAll("'", '&#39;');

function response(body, status = 200, type = 'text/html; charset=utf-8') {
  return new Response(body, {
    status,
    headers: {
      'content-type': type,
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
    },
  });
}

function input(name, value) {
  return `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`;
}

function page(filters, rows, more) {
  const options = Object.keys(WINDOWS).map(value =>
    `<option value="${value}"${filters.window === value ? ' selected' : ''}>${value}</option>`).join('');
  const headings = FIELDS.map(field => `<th scope="col">${escapeHtml(field)}</th>`).join('');
  const tableRows = rows.map(row => `<tr>${FIELDS.map(field => {
    const value = row[field] == null ? '—' :
      field === 'occurred_at_ms' ? new Date(row[field]).toISOString() : row[field];
    return `<td>${escapeHtml(value)}</td>`;
  }).join('')}</tr>`).join('');
  const last = rows.at(-1);
  const next = more ? `<form method="post">
    ${input('window', filters.window)}${input('ip', filters.ip)}${input('room', filters.room)}
    ${input('before_time', last.occurred_at_ms)}${input('before_id', last.id)}
    <button type="submit">Next page</button></form>` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1"><title>Private event report</title>
    <style>body{font:16px system-ui;margin:2rem;color:#222} label{display:inline-block;margin:.5rem}
    .table{overflow:auto} table{border-collapse:collapse} th,td{border:1px solid #bbb;padding:.4rem;text-align:left;white-space:nowrap}
    form{margin:1rem 0} button,input,select{font:inherit}</style></head><body>
    <h1>Private event report</h1>
    <p>This prototype is not deployed for real data. Missing values are shown as —.
    An IP filter includes matching visits and game events linked to the same browser when a matching visit
    falls within the selected period. It does not establish a game's IP or a person's identity.
    Reports can omit uncollected or undelivered events.</p>
    <form method="post"><label>Period <select name="window">${options}</select></label>
    <label>Exact IP <input name="ip" maxlength="45" value="${escapeHtml(filters.ip)}"></label>
    <label>Exact room ID <input name="room" maxlength="128" value="${escapeHtml(filters.room)}"></label>
    <button type="submit">Apply filters</button></form>
    <p>Showing ${rows.length} event(s), newest first${more ? '; more results are available' : ''}.</p>
    <div class="table"><table><thead><tr>${headings}</tr></thead><tbody>${tableRows}</tbody></table></div>
    ${next}</body></html>`;
}

async function authorized(env, ctx) {
  if (typeof env.REPORT_ACCESS_AUD !== 'string' || !env.REPORT_ACCESS_AUD ||
      typeof env.REPORT_OWNER_EMAIL !== 'string' || !env.REPORT_OWNER_EMAIL ||
      !ctx?.access || ctx.access.aud !== env.REPORT_ACCESS_AUD ||
      typeof ctx.access.getIdentity !== 'function') return false;
  const identity = await ctx.access.getIdentity();
  return typeof identity?.email === 'string' &&
    identity.email.toLowerCase() === env.REPORT_OWNER_EMAIL.toLowerCase();
}

function parseFilters(form) {
  const get = name => {
    const value = form?.get(name);
    return value == null ? '' : typeof value === 'string' ? value : null;
  };
  const window = get('window') || '24h', ip = get('ip'), room = get('room');
  const beforeTime = get('before_time'), beforeId = get('before_id');
  if (!Object.hasOwn(WINDOWS, window) || ip == null || ip.length > 45 ||
      room == null || room.length > 128 || beforeTime == null || beforeId == null ||
      Boolean(beforeTime) !== Boolean(beforeId) || beforeId.length > 128 ||
      (beforeTime && (!/^\d{1,15}$/.test(beforeTime) || !Number.isSafeInteger(Number(beforeTime))))) return null;
  return { window, ip, room, beforeTime, beforeId };
}

export default {
  async fetch(request, env, ctx) {
    if (!await authorized(env, ctx)) return response('Forbidden', 403, 'text/plain; charset=utf-8');
    if (new URL(request.url).pathname !== '/') return response('Not found', 404, 'text/plain; charset=utf-8');
    if (request.method !== 'GET' && request.method !== 'POST') {
      return response('Method not allowed', 405, 'text/plain; charset=utf-8');
    }
    let form;
    if (request.method === 'POST') {
      if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded')) {
        return response('Unsupported content type', 415, 'text/plain; charset=utf-8');
      }
      const body = await request.text();
      if (body.length > 2048) return response('Filters too large', 413, 'text/plain; charset=utf-8');
      form = new URLSearchParams(body);
    }
    const filters = parseFilters(form);
    if (!filters) return response('Invalid filters', 400, 'text/plain; charset=utf-8');
    const now = Date.now();
    const earliest = Math.max(now - WINDOWS[filters.window] * 60 * 60 * 1000, now - RETENTION_MS);
    const conditions = [
      'occurred_at_ms >= ?', 'occurred_at_ms <= ?',
      'occurred_at_ms >= (SELECT cutoff_ms FROM report_retention WHERE singleton = 1)',
    ];
    const args = [earliest, now];
    if (filters.ip) {
      conditions.push(`((report_events.event_type = 'visit' AND report_events.ip = ?)
        OR (report_events.event_type <> 'visit' AND report_events.visit_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM report_events AS linked_visit
          WHERE linked_visit.visit_id = report_events.visit_id AND linked_visit.event_type = 'visit'
            AND linked_visit.ip = ? AND linked_visit.occurred_at_ms BETWEEN ? AND ?
            AND linked_visit.occurred_at_ms >= (SELECT cutoff_ms FROM report_retention WHERE singleton = 1)
        )))`);
      args.push(filters.ip, filters.ip, earliest, now);
    }
    if (filters.room) { conditions.push('room_id = ?'); args.push(filters.room); }
    if (filters.beforeTime) {
      conditions.push('(occurred_at_ms < ? OR (occurred_at_ms = ? AND id < ?))');
      args.push(Number(filters.beforeTime), Number(filters.beforeTime), filters.beforeId);
    }
    const db = env.PRIVATE_REPORT_DB;
    const result = await db.batch([
      db.prepare('SELECT cutoff_ms FROM report_retention WHERE singleton = 1').bind(),
      db.prepare(`SELECT id, ${FIELDS.join(', ')} FROM report_events WHERE ${conditions.join(' AND ')}
        ORDER BY occurred_at_ms DESC, id DESC LIMIT ?`).bind(...args, PAGE_SIZE + 1),
    ]);
    if (result.length !== 2 || !result.every(item => item.success) ||
        !Array.isArray(result[0].results) || result[0].results.length !== 1 ||
        !Number.isSafeInteger(result[0].results[0].cutoff_ms) || result[0].results[0].cutoff_ms < 0 ||
        !Array.isArray(result[1].results)) throw new Error('Private report query failed or retention watermark is missing');
    const rows = result[1].results.slice(0, PAGE_SIZE);
    return response(page(filters, rows, result[1].results.length > PAGE_SIZE));
  },

  async scheduled(_event, env) {
    const db = env.PRIVATE_REPORT_DB;
    const now = Date.now(), cutoff = Math.max(0, now - RETENTION_MS);
    const results = await db.batch([
      db.prepare('UPDATE report_retention SET cutoff_ms = MAX(cutoff_ms, ?) WHERE singleton = 1').bind(cutoff),
      db.prepare('DELETE FROM report_events WHERE occurred_at_ms < (SELECT cutoff_ms FROM report_retention WHERE singleton = 1)').bind(),
      db.prepare(`DELETE FROM report_subjects WHERE last_activity_ms < (SELECT cutoff_ms FROM report_retention WHERE singleton = 1)
        AND NOT EXISTS (SELECT 1 FROM report_events WHERE visit_id = report_subjects.id)`).bind(),
      db.prepare(`DELETE FROM report_revocations WHERE expires_at_ms <=
        MAX(?, (SELECT cutoff_ms + ? FROM report_retention WHERE singleton = 1))`).bind(now, RETENTION_MS),
    ]);
    if (results.length !== 4 || !results.every(result => result.success) || results[0].meta?.changes !== 1)
      throw new Error('Private report retention cleanup failed or retention watermark is missing');
  },
};
