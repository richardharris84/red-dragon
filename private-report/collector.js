import { timingSafeEqual } from 'node:crypto';
import { COLUMNS, normalizeEvent, ReportEventValidationError } from './events.js';
import { requiresOptIn } from './regions.js';
import { RETENTION_MS } from './retention.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET = /^[0-9a-f]{64}$/;
const TOKEN = /^[a-z0-9_-]{32,256}$/i;
const encoder = new TextEncoder();
const REGISTRATION_MS = 10 * 60 * 1000;

function configuration(env) {
  if (env.COLLECTION_ENABLED !== 'true' || !env.PRIVATE_REPORT_DB ||
      typeof env.COLLECTOR_LIMITER?.limit !== 'function' ||
      typeof env.POLICY_VERSION !== 'string' || !/^[a-z0-9._-]{1,100}$/i.test(env.POLICY_VERSION) ||
      typeof env.GAME_INGEST_TOKEN !== 'string' || !TOKEN.test(env.GAME_INGEST_TOKEN) ||
      typeof env.SUBJECT_SIGNING_KEY !== 'string' || !TOKEN.test(env.SUBJECT_SIGNING_KEY) ||
      env.SUBJECT_SIGNING_KEY === env.GAME_INGEST_TOKEN) return null;
  try {
    const origin = new URL(env.PUBLIC_ORIGIN), policy = new URL(env.PRIVACY_NOTICE_URL);
    if (origin.protocol !== 'https:' || origin.origin !== env.PUBLIC_ORIGIN ||
        policy.protocol !== 'https:' || policy.username || policy.password) return null;
    return { origin: origin.origin, policy: policy.href };
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

function reply(body, status, origin) {
  const headers = {
    'cache-control': 'no-store', 'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff', 'vary': 'Origin',
  };
  if (origin) headers['access-control-allow-origin'] = origin;
  return new Response(body == null ? null : JSON.stringify(body), { status, headers });
}

function clientIp(request) {
  if (!request.cf) return null;
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip || ip.length > 45) return null;
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip) && ip.split('.').every(part => Number(part) <= 255)) return ip;
  if (!/^[\da-f:.]+$/i.test(ip) || !ip.includes(':')) return null;
  try { new URL(`http://[${ip}]/`); return ip; }
  catch (error) { if (error instanceof TypeError) return null; throw error; }
}

async function digest(value) {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
}

async function hashSecret(value) {
  return Array.from(await digest(value), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function signingKey(env) {
  return crypto.subtle.importKey('raw', encoder.encode(env.SUBJECT_SIGNING_KEY),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function proofData(body) {
  return encoder.encode(`${body.subject_id}.${body.secret}.${body.game_secret}.${body.issued_at_ms}.${body.policy_version}`);
}

async function signedProof(body, env) {
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', await signingKey(env), proofData(body)));
  return Array.from(signature, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function verifyProof(body, env) {
  if (!Number.isSafeInteger(body.issued_at_ms) || body.issued_at_ms < 0 ||
      typeof body.game_secret !== 'string' || !SECRET.test(body.game_secret) ||
      typeof body.policy_version !== 'string' || !/^[a-z0-9._-]{1,100}$/i.test(body.policy_version) ||
      typeof body.proof !== 'string' || !SECRET.test(body.proof)) return false;
  const signature = Uint8Array.from(body.proof.match(/../g), value => parseInt(value, 16));
  return crypto.subtle.verify('HMAC', await signingKey(env), signature, proofData(body));
}

async function serverAuthorized(request, env) {
  const value = request.headers.get('authorization') || '';
  const supplied = value.startsWith('Bearer ') ? value.slice(7) : '';
  return timingSafeEqual(await digest(supplied), await digest(env.GAME_INGEST_TOKEN));
}

async function readJson(request) {
  if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) return null;
  if (!request.body) return null;
  const reader = request.body.getReader(), chunks = [];
  let length = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > 8192) { await reader.cancel(); return null; }
    chunks.push(value);
  }
  const data = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) { data.set(chunk, offset); offset += chunk.byteLength; }
  try { return JSON.parse(new TextDecoder().decode(data)); }
  catch (error) { if (error instanceof SyntaxError) return null; throw error; }
}

function credentials(body, isGame = false) {
  return body && typeof body === 'object' && !Array.isArray(body) &&
    typeof body.subject_id === 'string' && UUID.test(body.subject_id) &&
    typeof body[isGame ? 'game_secret' : 'secret'] === 'string' && SECRET.test(body[isGame ? 'game_secret' : 'secret']);
}

function onlyKeys(body, keys) {
  return Object.keys(body).every(key => keys.includes(key));
}

function compareEventField(record, key) {
  // A retried visit retains the IP and timestamp from its first successful write.
  return record.event_type !== 'visit' || !['occurred_at_ms', 'ip'].includes(key);
}

function matches(record, saved) {
  return saved && COLUMNS.every(key => !compareEventField(record, key) || saved[key] === record[key]);
}

function checkBatch(results, count) {
  if (!Array.isArray(results) || results.length !== count || !results.every(item => item.success))
    throw new Error('Private analytics database operation failed');
}

async function storeEvent(db, record, subjectId, secretHash, now, registration, consent, policyVersion, isGame) {
  const cutoff = Math.max(0, now - RETENTION_MS);
  const compared = COLUMNS.filter(key => compareEventField(record, key));
  const hashColumn = isGame ? 'game_hash' : 'secret_hash';
  const statements = [];
  if (registration) statements.push(db.prepare(`INSERT INTO report_subjects
      (id, secret_hash, game_hash, last_activity_ms, consent_basis, policy_version)
      SELECT ?, ?, ?, ?, ?, ? FROM report_retention WHERE singleton = 1 AND ? >= cutoff_ms
        AND ? + ? > MAX(?, cutoff_ms + ?)
        AND NOT EXISTS (SELECT 1 FROM report_revocations WHERE secret_hash = ?)
        AND NOT EXISTS (SELECT 1 FROM report_events WHERE id = ?)
      ON CONFLICT(id) DO NOTHING`)
    .bind(subjectId, secretHash, registration.gameHash, now, consent.decision, consent.policyVersion, now,
      registration.issuedAt, REGISTRATION_MS, now, RETENTION_MS, secretHash, record.id));
  statements.push(
    db.prepare(`INSERT INTO report_events (${COLUMNS.join(', ')})
      SELECT ${COLUMNS.map(() => '?').join(', ')} FROM report_subjects, report_retention
      WHERE report_subjects.id = ? AND report_subjects.${hashColumn} = ? AND report_subjects.last_activity_ms >= ?
        AND (? IS NOT NULL OR report_subjects.policy_version = ?)
        AND (? = 0 OR report_subjects.consent_basis = 'allow')
        AND report_retention.singleton = 1 AND ? >= report_retention.cutoff_ms
      ON CONFLICT(id) DO NOTHING`)
      .bind(...COLUMNS.map(key => record[key]), subjectId, secretHash, cutoff, consent?.decision ?? null, policyVersion,
        isGame ? 1 : 0, record.occurred_at_ms),
    db.prepare(`SELECT ${COLUMNS.join(', ')} FROM report_events WHERE id = ?`).bind(record.id),
    db.prepare(`SELECT id FROM report_subjects WHERE id = ? AND ${hashColumn} = ? AND last_activity_ms >= ?
      AND (? IS NOT NULL OR policy_version = ?) AND (? = 0 OR consent_basis = 'allow')`)
      .bind(subjectId, secretHash, cutoff, consent?.decision ?? null, policyVersion, isGame ? 1 : 0),
    db.prepare('SELECT cutoff_ms FROM report_retention WHERE singleton = 1').bind(),
    db.prepare(`UPDATE report_subjects SET last_activity_ms = MAX(last_activity_ms, ?),
      consent_basis = COALESCE(?, consent_basis), policy_version = COALESCE(?, policy_version)
      WHERE id = ? AND ${hashColumn} = ? AND last_activity_ms >= ?
        AND (? = 0 OR consent_basis = 'allow')
        AND EXISTS (SELECT 1 FROM report_events WHERE ${compared.map(key => `${key} IS ?`).join(' AND ')})`)
      .bind(now, consent?.decision ?? null, consent?.policyVersion ?? null, subjectId, secretHash, cutoff,
        isGame ? 1 : 0, ...compared.map(key => record[key])),
  );
  const results = await db.batch(statements);
  checkBatch(results, registration ? 6 : 5);
  const offset = registration ? 1 : 0;
  const saved = results[offset + 1].results?.[0], subject = results[offset + 2].results?.[0];
  const watermark = results[offset + 3].results?.[0]?.cutoff_ms;
  if (!Number.isSafeInteger(watermark) || watermark < 0) throw new Error('Private analytics retention watermark missing');
  if (record.occurred_at_ms < watermark) return 410;
  if (!subject) return 403;
  if (!saved) throw new Error('Private analytics event was not stored');
  if (!matches(record, saved)) return 409;
  return 204;
}

async function withdraw(db, subjectId, secretHash, now, validProof) {
  const result = await db.batch([
    db.prepare('SELECT secret_hash FROM report_subjects WHERE id = ?').bind(subjectId),
    db.prepare(`DELETE FROM report_events WHERE visit_id = ? AND EXISTS
      (SELECT 1 FROM report_subjects WHERE id = ? AND secret_hash = ?)`).bind(subjectId, subjectId, secretHash),
    db.prepare(`INSERT INTO report_revocations (secret_hash, expires_at_ms)
      SELECT ?, ? WHERE ? = 1 OR EXISTS (SELECT 1 FROM report_subjects WHERE id = ? AND secret_hash = ?)
      ON CONFLICT(secret_hash) DO UPDATE SET expires_at_ms = MAX(expires_at_ms, excluded.expires_at_ms)`)
      .bind(secretHash, now + REGISTRATION_MS, validProof ? 1 : 0, subjectId, secretHash),
    db.prepare('DELETE FROM report_subjects WHERE id = ? AND secret_hash = ?').bind(subjectId, secretHash),
    db.prepare('SELECT id FROM report_events WHERE visit_id = ? LIMIT 1').bind(subjectId),
  ]);
  checkBatch(result, 5);
  const subject = result[0].results?.[0], orphan = result[4].results?.[0];
  if (subject && subject.secret_hash !== secretHash) return 403;
  if (orphan) throw new Error('Private analytics withdrawal left linked events');
  return 204;
}

export default {
  async fetch(request, env) {
    const config = configuration(env);
    if (!config) return reply({ error: 'Collection is disabled or not configured.' }, 503);
    const path = new URL(request.url).pathname;
    const isGame = path === '/game';
    const origin = request.headers.get('origin');
    if (!isGame && origin !== config.origin) return reply({ error: 'Forbidden' }, 403);
    const cors = isGame ? null : config.origin;
    if (request.method === 'OPTIONS' && !isGame) {
      return new Response(null, { status: 204, headers: {
        'access-control-allow-origin': cors, 'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type', 'cache-control': 'no-store', vary: 'Origin',
      } });
    }
    if (path === '/policy' && request.method === 'GET') {
      return reply({ requires_opt_in: requiresOptIn(request.cf?.country), notice_url: config.policy, policy_version: env.POLICY_VERSION }, 200, cors);
    }
    if (!['/prepare', '/register', '/visit', '/game', '/withdraw'].includes(path) || request.method !== 'POST')
      return reply({ error: 'Not found' }, 404, cors);
    if (isGame && !await serverAuthorized(request, env)) return reply({ error: 'Forbidden' }, 403);
    const ip = isGame ? null : clientIp(request);
    const limit = await env.COLLECTOR_LIMITER.limit({ key: isGame ? 'game' : ip || 'unknown' });
    if (!limit.success) return reply({ error: 'Rate limit exceeded' }, 429, cors);
    if (path === '/prepare') {
      const secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      const game_secret = Array.from(crypto.getRandomValues(new Uint8Array(32)), byte => byte.toString(16).padStart(2, '0')).join('');
      const prepared = { subject_id: crypto.randomUUID(), secret, game_secret, issued_at_ms: Date.now(), policy_version: env.POLICY_VERSION };
      return reply({ ...prepared, proof: await signedProof(prepared, env) }, 200, cors);
    }
    const body = await readJson(request);
    if (!credentials(body, isGame)) return reply({ error: 'Invalid request' }, 400, cors);
    const secretHash = await hashSecret(isGame ? body.game_secret : body.secret);
    if (path === '/withdraw') {
      if (!onlyKeys(body, ['subject_id', 'secret', 'game_secret', 'issued_at_ms', 'policy_version', 'proof'])) return reply({ error: 'Invalid request' }, 400, cors);
      const now = Date.now(), validProof = await verifyProof(body, env) &&
        body.issued_at_ms <= now && now - body.issued_at_ms < REGISTRATION_MS;
      return reply(null, await withdraw(env.PRIVATE_REPORT_DB, body.subject_id, secretHash, now, validProof), cors);
    }
    let event, registration, consent;
    if (path === '/register' || path === '/visit') {
      const keys = path === '/register'
        ? ['subject_id', 'secret', 'game_secret', 'decision', 'event_id', 'issued_at_ms', 'policy_version', 'proof']
        : ['subject_id', 'secret', 'decision', 'event_id', 'policy_version'];
      if (!onlyKeys(body, keys) ||
          !['allow', 'default'].includes(body.decision) || typeof body.event_id !== 'string' ||
          (requiresOptIn(request.cf?.country) && body.decision !== 'allow'))
        return reply({ error: 'Consent or request is invalid' }, 403, cors);
      if (body.policy_version !== env.POLICY_VERSION) return reply({ error: 'Privacy notice changed' }, 409, cors);
      if (path === '/register' && (!await verifyProof(body, env) || body.issued_at_ms > Date.now() ||
          Date.now() - body.issued_at_ms >= REGISTRATION_MS)) return reply({ error: 'Registration expired or invalid' }, 403, cors);
      event = { id: body.event_id, schema_version: 1, occurred_at_ms: Date.now(),
        event_type: 'visit', visit_id: body.subject_id, ip };
      consent = { decision: body.decision, policyVersion: env.POLICY_VERSION };
      if (path === '/register') registration = { issuedAt: body.issued_at_ms, gameHash: await hashSecret(body.game_secret) };
    } else {
      if (!onlyKeys(body, ['subject_id', 'game_secret', 'event']) || !body.event ||
          typeof body.event !== 'object' || Array.isArray(body.event) ||
          Object.hasOwn(body.event, 'ip') || Object.hasOwn(body.event, 'visit_id') || body.event.event_type === 'visit')
        return reply({ error: 'Invalid request' }, 400);
      event = { ...body.event, visit_id: body.subject_id, ip: null };
    }
    const now = Date.now();
    let record;
    try { record = normalizeEvent(event, now); }
    catch (error) {
      if (error instanceof ReportEventValidationError) return reply({ error: error.message }, 400, cors);
      throw error;
    }
    return reply(null, await storeEvent(env.PRIVATE_REPORT_DB, record, body.subject_id, secretHash, now, registration, consent, env.POLICY_VERSION, isGame), cors);
  },
};
