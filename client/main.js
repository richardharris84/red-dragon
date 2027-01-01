import './style.css';
import storyDocument from './story/index.html?raw';
import { Battlefield, OPENING_DURATION_MS } from './scene.js';
import { Connection } from './network.js';
import { PointerInput, attackMoveOrder, edgePan } from './input.js';
import { Soundscape } from './audio.js';
import { askJosh, displayJoshReply } from './josh.js';
import { OPT_OUT_KEY, PrivateAnalytics } from './private-analytics.js';
import cinzelLicenseUrl from './assets/fonts/Cinzel-OFL.txt?url';
import dmSansLicenseUrl from './assets/fonts/DM-Sans-OFL.txt?url';
import joshPortraitUrl from './assets/josh-portrait.jpg?url';
import joshPortraitWebpUrl from './assets/josh-portrait.webp?url';
import { Guidance, availableTips, tipText, TOPICS } from './guidance.js';
import { SIZE, GRID, CELL, COLORS, TRADER, BUILDINGS, UNITS, HEROES, ITEMS, MAX_HUMANS, HUMAN_LOBBY_SLOTS } from '../shared/content.js';
import { placementPreview } from '../shared/placement.js';

const $ = id => document.getElementById(id);
$('cinzel-license').href = cinzelLicenseUrl;
$('dm-sans-license').href = dmSansLicenseUrl;
const safe = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const markup = new Map();
function setMarkup(id, value) {
  if (markup.get(id) === value) return;
  $(id).innerHTML = value; markup.set(id, value);
}
let room = null, view = null, selected = [], mode = null, toastTimer, selectedItem = null, hoveredResource = null, outcomeSeen = null;
let placementPoint = null, hoverPosition = null, workerOrders = 'move';
let lastIdleWorker = null;
let lastBattleSound = 0, lastBuildingSound = 0;
const resourceNames = { gold: 'Gold deposit', lumber: 'Timber grove' };
const input = new PointerInput();
const sound = new Soundscape(toast);
const guide = new Guidance(toast);
const groups = new Map();
const commanderNameKey = 'red-dragon-commander-name-v1';
let connection, analytics;
function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500);
}
$('privacy-button').addEventListener('click', () => $('privacy').showModal());
$('menu-privacy-button').addEventListener('click', () => { $('menu').close(); $('privacy').showModal(); });
$('close-privacy').addEventListener('click', () => $('privacy').close());
if (import.meta.env.VITE_PRIVATE_ANALYTICS_URL) {
  const banner = $('private-analytics-banner'), settings = $('private-analytics-settings');
  settings.hidden = false;
  const renderAnalytics = state => {
    const defaultNotice = 'In your region, private reporting of your IP address and visits is enabled by default. Game activity is not reported unless you allow it. Live records are kept for 90 days, with additional provider backups. You can stop reporting and delete linked data.';
    const activeDefault = state.status === 'active' && !state.gameReporting;
    const messages = {
      disabled: 'Private analytics is unavailable.', loading: 'Checking analytics choices...',
      choice: 'Allow private reporting of your IP address, visits, war rooms and game activity? Live records are kept for 90 days, with additional provider backups. Declining does not affect gameplay.',
      notice: defaultNotice,
      active: activeDefault ? 'Site visit reporting is on. Game reporting is off until you allow it.' : 'Private analytics is enabled for this browser.',
      stopping: 'Stopping analytics and deleting linked data...',
      off: 'Private analytics is off for this browser.',
      error: `Private analytics could not complete the request: ${state.error}`,
    };
    $('private-analytics-status').textContent = messages[state.status];
    $('private-analytics-retry').hidden = state.status !== 'error';
    $('private-analytics-allow').hidden = !['choice', 'notice'].includes(state.status) && !activeDefault;
    $('private-analytics-allow').textContent = state.status === 'choice' ? 'Allow' : 'Allow game reporting';
    $('private-analytics-decline').textContent = state.status === 'choice' ? 'Decline' : 'Stop and delete linked data';
    $('private-analytics-dismiss').hidden = state.status === 'choice';
    for (const id of ['private-analytics-banner-notice', 'private-analytics-settings-notice']) {
      $(id).hidden = !state.policy;
      if (state.policy) $(id).href = state.policy.noticeUrl;
    }
    if (['choice', 'notice', 'error'].includes(state.status)) banner.hidden = false;
    if (!banner.hidden) $('private-analytics-banner-message').textContent = activeDefault ? defaultNotice : messages[state.status];
    connection?.syncPrivateAnalytics();
  };
  try {
    analytics = new PrivateAnalytics({
      url: import.meta.env.VITE_PRIVATE_ANALYTICS_URL, storage: localStorage, locks: navigator.locks,
      fetcher: window.fetch.bind(window), randomUUID: () => crypto.randomUUID(), onChange: renderAnalytics,
      afterNotice: () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))),
    });
    $('private-analytics-allow').addEventListener('click', async () => {
      await analytics.chooseAllow();
      if (analytics.state.status === 'active') banner.hidden = true;
    });
    $('private-analytics-decline').addEventListener('click', async () => {
      await analytics.chooseOff();
      if (analytics.state.status === 'off') banner.hidden = true;
    });
    $('private-analytics-dismiss').addEventListener('click', () => { banner.hidden = true; });
    $('private-analytics-manage').addEventListener('click', () => { $('privacy').close(); void analytics.openChoices(); });
    $('private-analytics-stop').addEventListener('click', () => { void analytics.chooseOff(); });
    $('private-analytics-retry').addEventListener('click', () => { void analytics.start(); });
    window.addEventListener('storage', event => {
      if (event.key === OPT_OUT_KEY && event.newValue !== null) analytics.observeOptOut();
    });
    void analytics.start();
  } catch (error) {
    renderAnalytics({ status: 'error', policy: null, error: error.message });
    $('private-analytics-retry').hidden = true;
  }
}
const graphicsKey = 'red-dragon-graphics-v1';
try {
  const saved = localStorage.getItem(graphicsKey);
  if (saved !== null && !['low', 'medium'].includes(saved)) throw new Error('Invalid graphics preference.');
  $('quality').value = matchMedia('(pointer: coarse)').matches ? 'low' : saved || 'medium';
} catch { toast('Your graphics preference could not be read. Use the graphics selector to choose a quality.'); }
const scene = new Battlefield($('world'), toast, { cinematic: true, quality: $('quality').value });
let openingTimer;
function finishOpening() {
  clearTimeout(openingTimer);
  scene.endOpening();
  $('opening').hidden = true;
  if (!room) $('welcome').hidden = false;
}
async function startOpening() {
  if (room || scene.reducedMotion.matches) return;
  $('welcome').hidden = true;
  try { await sound.prepare(); }
  catch (error) { toast(`Intro audio unavailable: ${error.message}. The cinematic will continue silently.`); }
  if (room) return;
  if (!scene.beginOpening()) { $('welcome').hidden = false; return; }
  $('opening').hidden = false;
  openingTimer = setTimeout(finishOpening, OPENING_DURATION_MS);
}
$('skip-opening').addEventListener('click', finishOpening);
scene.reducedMotion.addEventListener('change', () => { if (scene.reducedMotion.matches && !$('opening').hidden) finishOpening(); });
window.addEventListener('keydown', event => { if (event.key === 'Escape' && !$('opening').hidden) finishOpening(); });
if (document.readyState === 'complete') startOpening();
else window.addEventListener('load', startOpening, { once: true });
const setupMobile = matchMedia('(max-width: 760px), (hover: none) and (pointer: coarse)');
function setSetupExpanded(expanded) {
  $('setup-content').hidden = !expanded;
  $('setup-toggle').setAttribute('aria-expanded', String(expanded));
  $('setup-toggle').textContent = expanded ? 'Hide panel' : 'Start';
  $('welcome').classList.toggle('setup-collapsed', !expanded);
}
$('setup-toggle').addEventListener('click', () => setSetupExpanded($('setup-content').hidden));
setSetupExpanded(!setupMobile.matches);
setupMobile.addEventListener('change', () => setSetupExpanded(!setupMobile.matches));
let joshRequest = null;
const joshHistoryKey = 'red-dragon-josh-history-v1';
const joshArt = $('josh-art');
const reportJoshImageError = () => { $('josh-image-error').hidden = false; };
joshArt.addEventListener('error', reportJoshImageError);
$('ask-josh-button').addEventListener('click', () => {
  if (!joshArt.hasAttribute('src')) {
    $('josh-art-webp').srcset = joshPortraitWebpUrl;
    joshArt.src = joshPortraitUrl;
  }
  $('josh').showModal();
});
$('close-josh').addEventListener('click', () => $('josh').close());
$('josh').addEventListener('close', () => joshRequest?.abort());
$('josh-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (joshRequest) return;
  const request = new AbortController();
  joshRequest = request;
  $('josh-submit').disabled = true; $('josh-form').setAttribute('aria-busy', 'true');
  $('josh-error').textContent = '';
  $('josh-message').textContent = 'Josh is thinking... Replies time out after 10 seconds.';
  try {
    const seen = JSON.parse(sessionStorage.getItem(joshHistoryKey) || '[]');
    if (!Array.isArray(seen) || seen.some(id => !Number.isInteger(id) || id < 0)) throw new Error('Josh answer history is invalid.');
    const reply = await askJosh($('server-url').value.trim(), $('josh-question').value.trim(), request.signal, seen);
    if (!request.signal.aborted) {
      if (!seen.includes(reply.adviceId)) sessionStorage.setItem(joshHistoryKey, JSON.stringify([...seen, reply.adviceId]));
      $('josh-message').textContent = displayJoshReply(reply);
    }
  } catch (error) {
    $('josh-message').textContent = '';
    if (!request.signal.aborted) $('josh-error').textContent = error.name === 'TimeoutError' || error.name === 'AbortError' ?
      'Josh did not answer within 10 seconds. The server may be waking up; please try again.' : error instanceof TypeError ?
        'Could not reach Josh. Check Connection settings; the server may be waking up or need an update.' : `Josh could not answer: ${error.message}`;
  } finally {
    joshRequest = null; $('josh-submit').disabled = false; $('josh-form').removeAttribute('aria-busy');
  }
});
try { $('player-name').value = localStorage.getItem(commanderNameKey) || ''; }
catch { toast('Your saved commander name could not be read. Enter a name to continue.'); }
function rememberCommanderName(name) {
  try { localStorage.setItem(commanderNameKey, name); }
  catch { toast('Your commander name could not be remembered. You can still play, but may need to enter it next time.'); }
}
$('player-name').addEventListener('change', () => {
  const name = $('player-name').value.trim();
  if (name) rememberCommanderName(name);
});
connection = new Connection(receive, (status, live) => {
  if (!live) {
    guide.disconnect();
    if (mode?.action === 'build') delete mode.pending;
  }
  $('connection').classList.toggle('live', live);
  $('connection').replaceChildren(Object.assign(document.createElement('i'), {}), document.createTextNode(` ${status}`));
  if (!live && view) { $('battle-banner').textContent = 'Connection lost. The match may continue while you reconnect.'; $('battle-banner').hidden = false; }
}, message => {
  $('setup-error').textContent = message; toast(message);
});
if (analytics && import.meta.env.VITE_PRIVATE_ANALYTICS_TRUSTED_SERVER) {
  try {
    connection.configurePrivateAnalytics(import.meta.env.VITE_PRIVATE_ANALYTICS_TRUSTED_SERVER, () => analytics.gameSubject());
  } catch (error) {
    toast(`Private game analytics configuration error: ${error.message}`);
  }
}
function appendChat(entry) {
  const line = document.createElement('p');
  line.textContent = `${entry.channel === 'allies' ? '[Allies] ' : ''}${entry.name}: ${entry.text}`;
  const log = $('chat-log');
  log.append(line);
  while (log.children.length > 50) log.firstElementChild.remove();
  log.scrollTop = log.scrollHeight;
}
function setChatOpen(open) {
  $('chat-panel').hidden = !open;
  $('chat-toggle').setAttribute('aria-expanded', String(open));
  if (open) $('chat-message').focus();
}
$('chat-toggle').addEventListener('click', () => setChatOpen($('chat-panel').hidden));
$('chat-form').addEventListener('submit', event => {
  event.preventDefault();
  const text = $('chat-message').value.trim();
  if (!text) return;
  if (connection.send({ type: 'chat', channel: $('chat-channel').value, text })) $('chat-message').value = '';
});
$('chat-panel').addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); setChatOpen(false); $('chat-toggle').focus(); }
  event.stopPropagation();
});
const configured = import.meta.env.VITE_SERVER_URL;
$('server-url').value = connection.session?.server || configured || (['localhost', '127.0.0.1'].includes(location.hostname) ? `ws://${location.hostname}:3001/ws` : '');
if (!$('server-url').value) {
  $('setup-error').textContent = 'Game server not configured. This site needs a running WSS game server; enter its address in Connection settings.';
  document.querySelector('.server-settings').open = true;
}
$('resume-button').hidden = !connection.session;
$('forget-button').hidden = !connection.session;
let selectedRoom = null, rooms = [], opening = null, admission = null;
let countdownUntil = null;
function renderCountdown() {
  const seconds = countdownUntil === null ? 0 : Math.max(0, Math.ceil((countdownUntil - performance.now()) / 1000));
  $('countdown-status').hidden = !room?.multi || !connection.features.includes('auto-start-v1');
  $('countdown-status').textContent = countdownUntil === null ?
    'Countdown not active.' : `Setting sail in ${seconds} seconds.`;
}
setInterval(renderCountdown, 1000);
async function ensureRoomConnection() {
  const url = $('server-url').value.trim();
  if (connection.socket?.readyState === WebSocket.OPEN && connection.url === new URL(url).href) return;
  if (!opening) opening = connection.open(url).finally(() => { opening = null; });
  await opening;
}
function renderRooms() {
  $('room-list').innerHTML = rooms.length ? rooms.map(entry => `
    <button class="room-choice" data-room="${safe(entry.code)}" aria-pressed="${entry.code === selectedRoom?.code}" ${entry.humans >= entry.capacity ? 'disabled' : ''}>
      <strong>${safe(entry.name)}</strong><small>Host: ${safe(entry.host)} · ${entry.humans}/${entry.capacity} humans${entry.protected ? ' · Password' : ''}</small>
    </button>`).join('') : '<p class="muted">No open war rooms found.</p>';
  $('join-button').disabled = Boolean(admission) || !selectedRoom;
  $('join-password-label').hidden = !selectedRoom?.protected;
}
$('room-list').addEventListener('click', event => {
  const button = event.target.closest('[data-room]');
  if (!button) return;
  admission?.abort();
  selectedRoom = rooms.find(entry => entry.code === button.dataset.room) || null;
  $('join-password').value = '';
  renderRooms();
});
$('refresh-rooms').addEventListener('click', async () => {
  $('setup-error').textContent = '';
  try { await ensureRoomConnection(); connection.send({ type: 'list' }); }
  catch (error) { $('setup-error').textContent = error.message; toast(error.message); }
});
function describeHero() { $('hero-description').textContent = HEROES[$('hero-select').value].title; }
describeHero(); $('hero-select').addEventListener('change', describeHero);
async function enter(type) {
  if (admission) return;
  $('setup-error').textContent = '';
  let attempt;
  try {
    if (type === 'resume') { await connection.reconnect(); return; }
    const name = $('player-name').value.trim(), hero = $('hero-select').value;
    if (!name) {
      $('setup-error').textContent = 'Enter a commander name.'; $('player-name').focus();
      toast('Enter a commander name.'); return;
    }
    if (connection.session) {
      toast('You already have a saved room. Reconnect and explicitly abandon or leave it before creating another.');
      return;
    }
    let message;
    if (type === 'create') {
      const roomName = $('room-name').value.trim(), password = $('host-password').value;
      if (!roomName) { toast('Enter a war room name.'); $('room-name').focus(); return; }
      message = { type, name, hero, mode: 'ffa', multi: true, roomName, ...(password ? { password } : {}) };
    }
    else {
      if (!selectedRoom) { toast('Select a war room first.'); return; }
      const password = $('join-password').value;
      if (selectedRoom.protected && !password) { toast('Enter the room password.'); $('join-password').focus(); return; }
      message = { type, code: selectedRoom.code, name, hero, ...(password ? { password } : {}) };
    }
    attempt = new AbortController(); admission = attempt;
    const targetUrl = $('server-url').value.trim();
    $('create-button').disabled = true; $('join-button').disabled = true;
    await ensureRoomConnection();
    const sent = await connection.enterRoom(message, {
      trustedServer: configured, signal: attempt.signal,
      getToken: async action => {
        // The check sits below the fold on short screens, where a required checkbox would go unnoticed.
        const show = text => {
          $('bot-check-status').textContent = text;
          $('bot-check').hidden = false;
          $('bot-check').scrollIntoView({ block: 'center' });
        };
        show('Checking your browser before entering a war room. Follow any instructions in the box below.');
        const { getTurnstileToken } = await import('./turnstile.js');
        let token;
        try {
          token = await getTurnstileToken(import.meta.env.VITE_TURNSTILE_SITE_KEY, action, $('bot-widget'), attempt.signal,
            () => show('Tick the box below to confirm you are human.'));
        } catch (error) {
          // The server rate limits admissions without a token.
          if (attempt.signal.aborted || !connection.features?.includes('turnstile-fallback-v1')) throw error;
        }
        if ($('server-url').value.trim() !== targetUrl || (type === 'join' && selectedRoom?.code !== message.code)) {
          throw new Error('The selected room or server changed. Please try again.');
        }
        return token;
      },
    });
    if (sent) $(type === 'create' ? 'host-password' : 'join-password').value = '';
  } catch (error) { $('setup-error').textContent = error.message; toast(error.message); }
  finally {
    if (attempt) {
      admission = null; $('bot-check').hidden = true;
      $('create-button').disabled = false;
      $('join-button').disabled = !selectedRoom || selectedRoom.humans >= selectedRoom.capacity;
    }
  }
}
$('cancel-bot-check').addEventListener('click', () => admission?.abort());
$('server-url').addEventListener('change', () => admission?.abort());
$('create-button').addEventListener('click', () => enter('create'));
$('join-button').addEventListener('click', () => enter('join'));
$('resume-button').addEventListener('click', () => enter('resume'));
$('forget-button').addEventListener('click', () => {
  if (!confirm('Forget this browser’s reconnect key? You cannot reclaim your slot without it. Forgetting the key does not itself delete the server match.')) return;
  connection.forget(); $('resume-button').hidden = true; $('forget-button').hidden = true;
});
function receive(message) {
  if (message.type === 'warning') { toast(message.message); return; }
  if (message.type === 'ack') {
    guide.ack(message.seq, message.ok);
    if (mode?.action === 'build' && mode.pending === message.seq) {
      if (message.ok) setMode(null);
      else delete mode.pending;
    }
    return;
  }
  if (message.type === 'error' && mode?.action === 'build') delete mode.pending;
  if (message.type === 'chat-history') { $('chat-log').replaceChildren(); message.entries.forEach(appendChat); return; }
  if (message.type === 'chat') { appendChat(message.entry); return; }
  if (message.type === 'rooms') {
    rooms = message.rooms; selectedRoom = null; $('join-password').value = ''; renderRooms(); return;
  }
  if (message.type === 'session') guide.disconnect();
  if (message.type === 'session') { $('resume-button').hidden = false; $('forget-button').hidden = false; }
  if (message.type === 'left' || message.type === 'abandoned') {
    if (room && room.status !== 'lobby') {
      try { sessionStorage.removeItem(joshHistoryKey); }
      catch { toast('Josh answer history could not be cleared.'); }
    }
    guide.disconnect();
    room = null; view = null; selected = [];
    $('getting-started').hidden = true;
    outcomeSeen = null; $('outcome').hidden = true; document.body.classList.remove('show-outcome');
    hoverPosition = null; hoveredResource = null; renderResources(); scene.edge = { x: 0, z: 0 };
    $('lobby').hidden = true; $('welcome').hidden = false; $('hud').hidden = true; $('resources').hidden = true;
    $('match-title').hidden = false; $('battle-banner').hidden = true; $('resume-button').hidden = true;
    $('forget-button').hidden = true; $('touch-controls').hidden = true;
    $('desktop-controls').hidden = true; $('idle-worker').hidden = true; lastIdleWorker = null;
    $('chat').hidden = true; $('chat-log').replaceChildren(); setChatOpen(false);
    document.body.classList.remove('in-match'); setMode(null); input.reset();
    scene.reset();
    sound.setInMatch(false).catch(error => toast(`Music unavailable: ${error.message}. Retry from Menu.`));
    if (message.message) toast(message.message);
    return;
  }
  if (message.type !== 'lobby' && message.type !== 'state') return;
  sound.setInMatch(message.type === 'state').catch(error => toast(`Music unavailable: ${error.message}. Retry from Menu.`));
  const queueCancelled = message.type === 'lobby' && room && room.code === message.room.code && room.queuePosition && !message.room.queuePosition;
  room = message.room;
  if (queueCancelled) toast('The queued start was canceled. Press Set sail to try again.');
  const commanderName = room.slots[room.you].name;
  if ($('player-name').value !== commanderName) { $('player-name').value = commanderName; rememberCommanderName(commanderName); }
  $('welcome').hidden = true;
  const chatContainer = message.type === 'lobby' ? $('lobby').querySelector('.lobby-actions') : document.body;
  if ($('chat').parentElement !== chatContainer) chatContainer.prepend($('chat'));
  $('chat').hidden = !connection.features.includes('chat');
  $('lobby').hidden = message.type !== 'lobby';
  $('hud').hidden = message.type !== 'state';
  document.body.classList.toggle('in-match', message.type === 'state');
  $('touch-controls').hidden = message.type !== 'state';
  $('desktop-controls').hidden = message.type !== 'state';
  $('idle-worker').hidden = message.type !== 'state';
  if (message.type === 'lobby') renderLobby();
  else {
    if (view && !message.needsSync && !room.paused && message.state.tick > view.tick) {
      const previous = new Map(view.entities.map(entity => [entity.id, entity]));
      const attacks = message.state.entities.filter(entity => previous.has(entity.id) && entity.attackTick !== undefined &&
        message.state.tick - entity.attackTick <= 4 &&
        entity.attackTick !== previous.get(entity.id).attackTick);
      const buildingHit = message.state.entities.some(entity => entity.type === 'building' && previous.has(entity.id) &&
        entity.hp < previous.get(entity.id).hp);
      const now = performance.now();
      if (attacks.length && now - lastBattleSound >= 300) {
        sound.play(attacks.some(entity => entity.kind === 'ram') ? 'catapult' : attacks.some(entity => entity.kind === 'tower') ? 'tower' : 'battle');
        lastBattleSound = now;
      }
      if (buildingHit && now - lastBuildingSound >= 280) { sound.play('buildingHit'); lastBuildingSound = now; }
    }
    view = message.state;
    scene.setView(view);
    const idle = idleWorkers();
    $('idle-worker').disabled = idle.length === 0;
    $('idle-worker').querySelector('span').textContent = String(idle.length);
    $('idle-worker').setAttribute('aria-label', `Select idle peasant (${idle.length} idle)`);
    refreshPlacement();
    guide.observe(view, room.code);
    if (!$('getting-started').hidden) renderGettingStarted();
    select(selected.filter(id => view.entities.some(e => e.id === id)), false);
    $('resources').hidden = false; $('match-title').hidden = true;
    const player = view.players[view.you];
    const battlefield = view.map?.kind === 'fantasy' ? 'battlefield' : 'island';
    $('resources').innerHTML = `<span>◆ ${Math.floor(player.gold)} <small>GOLD</small></span><span>♣ ${Math.floor(player.lumber)} <small>LUMBER</small></span><span>${player.supply.used}/${player.supply.cap} <small>SUPPLY</small></span>`;
    $('game-clock').textContent = `${String(Math.floor(view.tick / 1200)).padStart(2, '0')}:${String(Math.floor(view.tick / 20) % 60).padStart(2, '0')}`;
    $('battle-banner').hidden = !room.paused && view.winner === null && !player.eliminated;
    $('battle-banner').textContent = room.fault || (view.winner !== null ? view.winner === -1 ? `The ${battlefield} falls silent. Draw.` : view.winner === player.team ? `VICTORY — The ${battlefield} is yours.` : `DEFEAT — Another banner claims the ${battlefield}.` : player.eliminated ? 'Your stronghold has fallen. Watching your team.' : 'The match is halted.');
    if (message.needsSync && room.recovered) toast('Restored from the last durable checkpoint. Recent actions may have rolled back.');
    if (view.winner !== null && outcomeSeen !== room.code) {
      outcomeSeen = room.code;
      const won = view.winner === player.team;
      $('outcome-title').textContent = view.winner === -1 ? `The ${battlefield} rests` : won ? 'Victory is yours' : 'Your oath endures';
      $('outcome-description').textContent = view.winner === -1 ? (view.map?.kind === 'fantasy' ? 'No banner claims the field. Another battle awaits.' : 'No banner claims these shores. Another voyage awaits.') :
        won ? 'Your alliance stands triumphant beneath the crimson wings.' : `Another banner claims the ${battlefield}. Return wiser, commander.`;
      $('outcome').hidden = false; document.body.classList.add('show-outcome'); scene.celebrate(true);
      if (won) sound.play('level');
    }
    renderMinimap();
  }
}
function renderLobby() {
  $('lobby-code').textContent = room.roomName || 'Your company';
  countdownUntil = typeof room.startInMs === 'number' ? performance.now() + room.startInMs : null;
  renderCountdown();
  $('queue-status').hidden = !room.queuePosition;
  $('queue-status').textContent = room.queuePosition ? `Waiting for a match slot · position ${room.queuePosition}. Wait time varies.` : '';
  $('cancel-queue').hidden = !room.queuePosition || room.you !== room.creator;
  const ratioSupported = room.multi && connection.features.includes('computer-ratio');
  $('countdown-help').hidden = !room.multi || !connection.features.includes('auto-start-v1');
  $('computer-ratio-label').hidden = !ratioSupported;
  $('computer-ratio').disabled = room.you !== room.creator;
  $('computer-ratio').value = String(room.computersPerHuman ?? '');
  $('map-choice-label').hidden = !room.multi || !connection.features.includes('fantasy-map-v1');
  $('map-choice').disabled = room.you !== room.creator;
  $('map-choice').value = room.mapKind || 'islands';
  if (room.multi) {
    const humanCount = room.slots.slice(0, HUMAN_LOBBY_SLOTS).filter(slot => slot.controller === 'human').length;
    $('lobby-description').textContent = humanCount > MAX_HUMANS ?
      `You are ${room.slots[room.you].name} · At most ${MAX_HUMANS} humans can start. Extra players must leave.` :
      `You are ${room.slots[room.you].name} · Each human has a starting region. The host can assign human alliances.`;
    const creator = room.you === room.creator;
    const automatic = connection.features.includes('auto-start-v1');
    for (const id of ['ready-button', 'top-ready-button']) $(id).hidden = creator && automatic;
    const slotCard = (index, label) => {
      const slot = room.slots[index], humanSlot = index < HUMAN_LOBBY_SLOTS, human = slot.controller === 'human';
      const options = humanSlot ? ['human', 'open', 'closed'] : ['ai', 'closed'];
      return `<article class="slot" style="--team:${COLORS[index]}">
        <div class="eyebrow">${label}${index === room.you ? ' · YOU' : ''}</div>
        <h3>${safe(slot.name)}</h3>
        <div class="slot-status">${human ? `${slot.connected ? 'Connected' : 'Disconnected'} · ${index === room.creator && automatic ? 'Host' : slot.ready ? 'Ready' : 'Not ready'}` : slot.controller === 'ai' ? 'Computer opponent' : slot.controller === 'closed' ? 'Closed' : 'Awaiting a commander'}</div>
        <label>Slot<select data-slot="${index}" data-field="controller" ${!creator || human ? 'disabled' : ''}>
          ${options.map(kind => `<option value="${kind}" ${kind === slot.controller ? 'selected' : ''} ${kind === 'human' && !human ? 'disabled' : ''}>${kind === 'ai' ? 'Computer' : kind === 'open' ? 'Open for human' : kind === 'closed' ? 'Closed' : 'Human'}</option>`).join('')}
        </select></label>
        <label>Hero<select data-slot="${index}" data-field="hero" ${index !== room.you && !(creator && !human) ? 'disabled' : ''}>
          ${Object.entries(HEROES).map(([key, hero]) => `<option value="${key}" ${slot.hero === key ? 'selected' : ''}>${hero.name}</option>`).join('')}
        </select></label>
        ${human && connection.features.includes('races-v1') ? `<label>Race<select data-slot="${index}" data-field="race" ${index !== room.you ? 'disabled' : ''}>
          <option value="human" ${slot.race !== 'elf' ? 'selected' : ''}>Human</option><option value="elf" ${slot.race === 'elf' ? 'selected' : ''}>Elf</option>
        </select></label>` : ''}
        <label>Alliance<select data-slot="${index}" data-field="team" ${!creator ? 'disabled' : ''}>
          ${Array.from({ length: 24 }, (_, team) => `<option value="${team}" ${slot.team === team ? 'selected' : ''}>Team ${team + 1}</option>`).join('')}
        </select></label>
        ${slot.controller === 'ai' ? `<label>AI difficulty<select data-slot="${index}" data-field="difficulty" ${!creator ? 'disabled' : ''}>
          <option value="easy" ${slot.difficulty === 'easy' ? 'selected' : ''}>Easy</option><option value="normal" ${slot.difficulty !== 'easy' ? 'selected' : ''}>Normal</option>
        </select></label>` : ''}
      </article>`;
    };
    const template = document.createElement('template');
    const islands = Array.from({ length: HUMAN_LOBBY_SLOTS }, (_, island) => island)
      .filter(island => island < MAX_HUMANS || room.slots[island].controller === 'human');
    template.innerHTML = islands.map(island => `
      <section class="island-slot" data-island="${island}"><h3>${room.mapKind === 'fantasy' ? 'Region' : 'Island'} ${island + 1}</h3>
        ${slotCard(island, 'HUMAN')}
        ${!ratioSupported && room.slots[island].controller === 'human' ? `<details data-island="${island}"><summary>Computer slots</summary>${slotCard(HUMAN_LOBBY_SLOTS + island * 2, 'COMPUTER 1')}${slotCard(HUMAN_LOBBY_SLOTS + island * 2 + 1, 'COMPUTER 2')}</details>` : ''}
      </section>`).join('');
    const container = $('slots');
    if (container.children.length !== islands.length || islands.some((island, index) => container.children[index]?.dataset.island !== String(island)))
      container.replaceChildren(template.content);
    else for (const [index, desired] of [...template.content.children].entries()) {
      const current = container.children[index];
      current.querySelector(':scope > h3').textContent = desired.querySelector(':scope > h3').textContent;
      const oldHuman = current.querySelector(':scope > article'), newHuman = desired.querySelector(':scope > article');
      if (oldHuman.outerHTML !== newHuman.outerHTML) oldHuman.replaceWith(newHuman);
      const oldDetails = current.querySelector(':scope > details'), newDetails = desired.querySelector(':scope > details');
      if (!oldDetails && newDetails) current.append(newDetails);
      else if (oldDetails && !newDetails) oldDetails.remove();
      else if (oldDetails && newDetails) {
        const oldCards = oldDetails.querySelectorAll(':scope > article'), newCards = newDetails.querySelectorAll(':scope > article');
        for (let i = 0; i < oldCards.length; i++)
          if (oldCards[i].outerHTML !== newCards[i].outerHTML) oldCards[i].replaceWith(newCards[i]);
      }
    }
    for (const id of ['ready-button', 'top-ready-button']) $(id).textContent = room.slots[room.you].ready ? 'Unready' : 'Ready';
    $('start-button').hidden = !creator || Boolean(room.queuePosition);
    return;
  }
  $('lobby-description').textContent = `${room.mode === 'ffa' ? '1v1v1 · Three-way free-for-all' : '2v1 · Unequal alliances'} · You are ${room.slots[room.you].name}`;
  for (const id of ['ready-button', 'top-ready-button']) $(id).hidden = false;
  const creator = room.you === room.creator;
  $('slots').innerHTML = room.slots.map((slot, i) => `
    <article class="slot" style="--team:${COLORS[i]}">
      <div class="eyebrow">COMMANDER 0${i + 1} ${i === room.you ? '· YOU' : ''}</div>
      <h3>${safe(slot.name)}</h3>
      <div class="slot-status">${slot.controller === 'ai' ? 'Computer opponent' : slot.controller === 'open' ? 'Awaiting a commander' : `${slot.connected ? 'Connected' : 'Disconnected'} · ${slot.ready ? 'Ready' : 'Not ready'}`}</div>
      <label>Commander<select data-slot="${i}" data-field="controller" ${!creator || slot.controller === 'human' ? 'disabled' : ''}>
        ${['human', 'open', 'ai'].map(kind => `<option value="${kind}" ${kind === slot.controller ? 'selected' : ''} ${kind === 'human' && slot.controller !== 'human' ? 'disabled' : ''}>${kind === 'ai' ? 'Computer (AI)' : kind === 'open' ? 'Open for human' : 'Human player'}</option>`).join('')}
      </select></label>
      <label>Hero<select data-slot="${i}" data-field="hero" ${i !== room.you && !(creator && slot.controller !== 'human') ? 'disabled' : ''}>
        ${Object.entries(HEROES).map(([key, hero]) => `<option value="${key}" ${slot.hero === key ? 'selected' : ''}>${hero.name}</option>`).join('')}
      </select></label>
      ${slot.controller === 'human' && connection.features.includes('races-v1') ? `<label>Race<select data-slot="${i}" data-field="race" ${i !== room.you ? 'disabled' : ''}>
        <option value="human" ${slot.race !== 'elf' ? 'selected' : ''}>Human</option><option value="elf" ${slot.race === 'elf' ? 'selected' : ''}>Elf</option>
      </select></label>` : ''}
      <label>Alliance<select data-slot="${i}" data-field="team" ${!creator ? 'disabled' : ''}>
        ${[0, 1, 2].map(team => `<option value="${team}" ${slot.team === team ? 'selected' : ''}>Team ${team + 1}</option>`).join('')}
      </select></label>
      ${slot.controller === 'ai' ? `<label>AI difficulty<select data-slot="${i}" data-field="difficulty" ${!creator || !connection.features.includes('ai-difficulty') ? 'disabled' : ''}>
        <option value="easy" ${slot.difficulty === 'easy' ? 'selected' : ''}>Easy</option><option value="normal" ${slot.difficulty !== 'easy' ? 'selected' : ''}>Normal</option>
      </select></label>` : ''}
    </article>`).join('');
  for (const id of ['ready-button', 'top-ready-button']) $(id).textContent = room.slots[room.you].ready ? 'Unready' : 'Ready';
  $('start-button').hidden = !creator || Boolean(room.queuePosition);
}
$('computer-ratio').addEventListener('change', event => connection.send({ type: 'computerRatio', computersPerHuman: Number(event.target.value) }));
$('map-choice').addEventListener('change', event => connection.send({ type: 'mapChoice', map: event.target.value }));
$('slots').addEventListener('change', event => {
  const element = event.target, index = Number(element.dataset.slot), field = element.dataset.field;
  const slot = room.slots[index];
  if ((field === 'hero' || field === 'race') && index === room.you) connection.send({ type: 'profile', name: slot.name, hero: field === 'hero' ? element.value : slot.hero, ...(connection.features.includes('races-v1') ? { race: field === 'race' ? element.value : slot.race || 'human' } : {}) });
  else connection.send({ type: 'configure', slot: index, controller: field === 'controller' ? element.value : slot.controller, hero: field === 'hero' ? element.value : slot.hero, team: field === 'team' ? Number(element.value) : slot.team, ...(connection.features.includes('ai-difficulty') ? { difficulty: field === 'difficulty' ? element.value : slot.difficulty || 'easy' } : {}) });
});
for (const id of ['ready-button', 'top-ready-button'])
  $(id).addEventListener('click', () => connection.send({ type: 'ready', ready: !room.slots[room.you].ready }));
$('start-button').addEventListener('click', () => connection.send({ type: 'start' }));
$('cancel-queue').addEventListener('click', () => connection.send({ type: 'cancelQueue' }));
$('invite-button').addEventListener('click', async () => {
  const url = new URL(location.href); url.searchParams.delete('room');
  try { await navigator.clipboard.writeText(url.href); toast(`Site link copied. Friends can find "${room.roomName}" in the room list.`); }
  catch { toast(`Clipboard unavailable. Share the site and room name: ${room.roomName}.`); }
});
function abandon() {
  if (!room) return;
  const prompt = room.you === room.creator ? 'Exit and end this room and match for everyone?' :
    room.status === 'lobby' ? 'Exit this room?' : 'Exit and eliminate your forces from this match?';
  if (confirm(prompt)) connection.send({ type: 'exit' });
}
$('top-abandon-lobby').addEventListener('click', abandon);
$('abandon-button').addEventListener('click', () => { abandon(); $('menu').close(); });
$('outcome-exit').addEventListener('click', abandon);
$('resign-button').addEventListener('click', () => {
  if (confirm('Resign and eliminate your forces from this match?')) connection.send({ type: 'resign' });
  $('menu').close();
});
$('help-button').addEventListener('click', () => $('help').showModal());
$('menu-help-button').addEventListener('click', () => { $('menu').close(); $('help').showModal(); });
$('close-help').addEventListener('click', () => $('help').close());
$('story-button').addEventListener('click', () => {
  if (!$('story-content').firstElementChild) {
    const article = new DOMParser().parseFromString(storyDocument, 'text/html').querySelector('article');
    if (article) $('story-content').append(document.importNode(article, true));
    else $('story-error').hidden = false;
  }
  $('story-dialog').showModal();
});
$('close-story').addEventListener('click', () => $('story-dialog').close());
$('menu-button').addEventListener('click', () => { $('menu-room').textContent = room ? `${room.roomName || 'War room'} · ${room.slots[room.you].name}` : 'No active room'; $('menu').showModal(); });
$('close-menu').addEventListener('click', () => $('menu').close());
$('review-battle').addEventListener('click', () => {
  $('outcome').hidden = true; document.body.classList.remove('show-outcome'); scene.celebrate(false);
});
$('sound-button').addEventListener('click', async () => {
  try { await sound.toggle(); }
  catch (error) { toast(`Audio unavailable: ${error.message}`); }
  finally { renderAudio(); }
});
function renderAudio() { $('sound-button').textContent = sound.enabled ? 'Mute music, sound and ambience' : 'Enable music, sound and ambience'; }
renderAudio();
function unlockAudio(event) {
  if (!event.isTrusted || event.target.closest?.('#sound-button')) return;
  sound.unlock().catch(error => toast(`Audio unavailable: ${error.message}. Interact with the game to retry.`));
}
window.addEventListener('pointerdown', unlockAudio, true);
window.addEventListener('keydown', unlockAudio, true);
sound.unlock().catch(error => toast(`Audio unavailable: ${error.message}. Interact with the game to retry.`));
$('tip-dismiss').addEventListener('click', () => { guide.dismiss(); renderGuide(0); });
$('tip-hide').addEventListener('click', () => { guide.hide(); renderGuide(0); });
$('tips-button').addEventListener('click', () => { guide.hide(!guide.hidden); renderGuide(0); });
$('tips-reset').addEventListener('click', () => { guide.reset(); renderGuide(0); toast('Beginner tips and action progress reset.'); });
function renderGettingStarted() {
  const tasks = guide.walkthroughProgress();
  setMarkup('getting-started-list', tasks.map(task => `
    <li class="getting-started-task${task.done ? ' done' : ''}">
      <span class="getting-started-check" aria-hidden="true">${task.done ? '✓' : ''}</span>
      <div><strong>${safe(task.title)}</strong><small>${safe(task.instruction)}</small></div>
      <span class="getting-started-progress">${task.done ? 'Complete' : `${task.value}/${task.target}`}</span>
    </li>`).join(''));
  const complete = tasks.filter(task => task.done).length;
  const summary = view && view.players[view.you].walkthroughVersion !== 1 ?
    'This game server must be updated before trial progress can be tracked.' : complete === tasks.length ?
    'All trial tasks complete. Your company is ready.' :
    `${complete} of ${tasks.length} trials complete.`;
  if ($('getting-started-summary').textContent !== summary) $('getting-started-summary').textContent = summary;
}
function openGettingStarted() {
  renderGettingStarted();
  $('getting-started').hidden = false;
}
$('getting-started-button').addEventListener('click', openGettingStarted);
$('getting-started-open').addEventListener('click', openGettingStarted);
$('getting-started-menu').addEventListener('click', () => { $('menu').close(); openGettingStarted(); });
$('getting-started-close').addEventListener('click', () => { $('getting-started').hidden = true; });
$('getting-started-reset').addEventListener('click', () => {
  guide.resetWalkthrough();
  renderGettingStarted();
  toast('Getting Started trial progress reset.');
});
function activePlay() {
  return Boolean(view && room?.status === 'running' && !room.paused && view.winner === null && !view.players[view.you].eliminated &&
    connection.socket?.readyState === WebSocket.OPEN && !document.hidden && document.hasFocus() && !document.querySelector('dialog[open]'));
}
function renderGuide(seconds) {
  const unobstructed = !mode && $('resource-info').hidden && !document.body.classList.contains('show-minimap');
  const key = guide.advance(seconds, activePlay() && unobstructed, availableTips(view));
  $('beginner-tip').hidden = !key;
  if (key) $('tip-text').textContent = tipText(key, document.body.classList.contains('touch-layout'));
  $('tips-button').textContent = guide.hidden ? 'Show beginner tips' : 'Hide beginner tips';
  $('tips-progress').textContent = `${guide.done.size}/${TOPICS.length} actions explored`;
}
let guideTime = performance.now();
let guideCamera = { x: scene.target.x, z: scene.target.z };
setInterval(() => {
  const now = performance.now();
  if (activePlay() && (scene.edge.x || scene.edge.z || scene.keys.size) &&
    (scene.target.x !== guideCamera.x || scene.target.z !== guideCamera.z)) guide.mark('camera');
  if (hoverPosition && (scene.edge.x || scene.edge.z || scene.keys.size)) updateResourceHover(scene.point(hoverPosition));
  guideCamera = { x: scene.target.x, z: scene.target.z };
  renderGuide(Math.min(0.5, (now - guideTime) / 1000)); guideTime = now;
}, 250);
$('quality').addEventListener('change', event => {
  scene.quality(event.target.value); document.body.classList.toggle('low-graphics', event.target.value === 'low');
  try { localStorage.setItem(graphicsKey, event.target.value); }
  catch { toast('Your graphics preference could not be remembered. You may need to select it again next visit.'); }
});
if (matchMedia('(pointer: coarse)').matches) $('quality').value = 'low';
document.body.classList.toggle('low-graphics', $('quality').value === 'low');
document.querySelector('.brand').addEventListener('click', event => { event.preventDefault(); $('help').showModal(); });

function select(ids, user = true) {
  const next = [...new Set(ids)];
  const changed = next.join(',') !== selected.join(',');
  if (changed) { selectedItem = null; workerOrders = 'move'; }
  selected = next; scene.setSelection(selected); renderSelection();
  if (changed) sound.play('select');
  if (changed && next.length && user && activePlay()) guide.mark('select');
}
function selectedEntities() { return view ? selected.map(id => view.entities.find(e => e.id === id)).filter(Boolean) : []; }
function selectedUnits() { return selectedEntities().filter(e => e.owner === view.you && e.type === 'unit'); }
function idleWorkers() {
  return view ? view.entities.filter(e => e.owner === view.you && e.kind === 'worker' && !e.order && !e.inCombat) : [];
}
$('idle-worker').addEventListener('click', () => {
  const workers = idleWorkers();
  if (!workers.length) return;
  const index = workers.findIndex(worker => worker.id === lastIdleWorker);
  const worker = workers[(index + 1) % workers.length];
  lastIdleWorker = worker.id;
  select([worker.id]); scene.center(worker);
});
function renderResources() {
  const workers = selectedEntities().filter(e => e.owner === view.you && e.kind === 'worker');
  const gathering = workers.filter(e => e.order?.action === 'gather');
  const resources = view?.entities.filter(e => e.type === 'resource' && !e.remembered) || [];
  const targets = resources.filter(e => gathering.some(worker => worker.order.target === e.id));
  const hovered = resources.find(e => e.id === hoveredResource);
  const resource = hovered || selectedEntities().find(e => e.type === 'resource') || targets[0];
  scene.setSelection([...selected, ...targets.map(e => e.id), ...(hovered ? [hovered.id] : [])]);
  $('resource-info').hidden = !resource && !gathering.length;
  if (!resource && !gathering.length) return;
  const summary = ['gold', 'lumber'].flatMap(kind => {
    const assigned = gathering.filter(worker => resources.find(e => e.id === worker.order.target)?.kind === kind);
    const carried = workers.reduce((sum, worker) => sum + (worker.carry?.kind === kind ? worker.carry.amount : 0), 0);
    if (!assigned.length && !carried) return [];
    return [`${kind === 'gold' ? 'Gold' : 'Lumber'}: ${assigned.length} worker${assigned.length === 1 ? '' : 's'} · carrying ${Math.floor(carried)}`];
  });
  const count = resource ? view.entities.filter(e => e.owner === view.you && e.kind === 'worker' && e.order?.action === 'gather' && e.order.target === resource.id).length : 0;
  $('resource-info').dataset.kind = resource?.kind || '';
  setMarkup('resource-info', `<strong>${resource ? resourceNames[resource.kind] : 'Gathering orders'}</strong>
    ${resource ? `<span>${Math.floor(resource.amount).toLocaleString('en-US')} ${resource.kind} remaining · ${count} of your workers assigned</span>` : ''}
    ${!resource && gathering.length ? '<span>Assigned resource is outside current vision.</span>' : ''}
    ${summary.length ? `<span>${summary.join(' / ')}</span>` : ''}
    <span>${gathering.length ? 'Carried resources are credited at your Hearthhold.' : workers.length ? 'Right-click to gather, or use Command on touch.' : 'Select workers, then right-click or Command-tap to gather.'}</span>`);
}
function setMode(value) {
  mode = value;
  placementPoint = null;
  $('order-mode').hidden = !mode;
  $('order-mode').textContent = mode ? `${mode.label} — click a target · right-click / Escape to cancel` : '';
  scene.ghost.visible = false;
  if (mode?.action === 'build') {
    scene.ghost.scale.setScalar(BUILDINGS[mode.kind].radius);
    scene.ghost.material.color.set('#e5c084');
  }
  document.querySelectorAll('#touch-controls button').forEach(button => button.setAttribute('aria-pressed', String(mode?.action === button.dataset.quick)));
}
function refreshPlacement() {
  if (mode?.action !== 'build' || !placementPoint || !view) return;
  scene.ghost.visible = true;
  scene.ghost.position.set(placementPoint.x, 0.5, placementPoint.z);
  const status = placementPreview(mode.kind, placementPoint, view);
  scene.ghost.material.color.set(status === 'valid' ? '#66e091' : status === 'invalid' ? '#f05b53' : '#e5c084');
}
function command(value) {
  if (!view || room.paused || room.status !== 'running') { toast('The match must be active and not halted.'); return false; }
  if (!connection.command(value)) return false;
  sound.play('order'); guide.sent(connection.seq, value.action);
  return true;
}
function renderSelection() {
  if (!view) return;
  renderResources();
  $('drop-item').hidden = true;
  const entities = selectedEntities(), e = entities[0];
  const own = e?.owner === view.you;
  const workersSelected = own && e.type === 'unit' && entities.some(unit => unit.owner === view.you && unit.kind === 'worker');
  $('worker-order-tabs').hidden = !workersSelected;
  document.querySelectorAll('#worker-order-tabs button').forEach(button => button.setAttribute('aria-pressed', String(button.dataset.workerOrders === workerOrders)));
  if (!e) {
    const player = view.players[view.you];
    $('selection-summary').innerHTML = `<h3>${view.map?.kind === 'fantasy' ? 'Your battlefield awaits' : 'Your island awaits'}</h3><p>Select workers to gather and build. Right-click to give orders.</p><p>${player.heroDead ? 'Your hero has fallen. Select the Oath Sanctuary to revive.' : 'Space centers your hero. A + click orders attack-move.'}</p>`;
    setMarkup('selection-list', ''); setMarkup('inventory', ''); setMarkup('commands', '');
    return;
  }
  const name = e.campGuard ? 'Camp Guardian' : e.kind === 'hero' ? HEROES[e.archetype].name : (BUILDINGS[e.kind] || UNITS[e.kind] || { name: resourceNames[e.kind] }).name;
  const combatStats = e.kind === 'ram' ? UNITS.ram : e.kind === 'tower' ? BUILDINGS.tower : null;
  const training = own && e.type === 'building' && e.queue?.[0]?.kind !== 'upgrade' ? e.queue?.[0] : null;
  $('selection-summary').innerHTML = `<h3>${safe(name)} ${e.kind === 'hero' ? `<small>· Level ${e.level}</small>` : entities.length > 1 ? `<small>+${entities.length - 1}</small>` : ''}</h3>
    <p>${e.type === 'resource' ? `${Math.floor(e.amount)} ${e.kind} remaining` : `${Math.ceil(e.hp)} / ${e.maxHp} health ${e.construction ? `· Building: ${Math.ceil(e.construction)}s` : ''}`}${e.remembered ? ' · Last seen, not live' : ''}</p>
    ${e.type !== 'resource' ? `<div class="meter"><i style="width:${Math.max(0, e.hp / e.maxHp * 100)}%"></i></div>` : ''}
    ${combatStats ? `<p>Base damage ${combatStats.damage}${e.kind === 'ram' ? ' · triple vs. buildings' : ''} · Range ${combatStats.range} · Armor ${combatStats.armor}</p>` : ''}
    ${e.campGuard ? '<p>Defeat the last guardian with a unit to claim 200 gold for its owner.</p>' : ''}
    ${e.kind === 'hero' ? `<div class="meter mana"><i style="width:${e.mana / e.maxMana * 100}%"></i></div><p>${Math.floor(e.mana)} mana ${own ? `· ${e.level < 10 ? `${e.xp}/${e.level * 100} XP` : 'Maximum level'} · ${e.points} skill points` : ''}</p>` : ''}
    ${own && e.rally ? `<p>Rally: ${e.rally.x.toFixed(1)}, ${e.rally.z.toFixed(1)}</p>` : ''}
    ${own && e.queue?.length ? `<p>${e.queue.map(q => `${safe(q.kind === 'upgrade' ? 'Army upgrade' : UNITS[q.kind].name)} ${Math.ceil(q.remaining)}s`).join(' / ')}</p>` : ''}
    ${training ? `<progress class="production-progress" aria-label="${safe(UNITS[training.kind].name)} training progress" max="${training.time}" value="${Math.max(0, Math.min(training.time, training.time - training.remaining))}"></progress>` : ''}`;
  setMarkup('selection-list', entities.slice(0, 30).map(unit => `<button data-select="${unit.id}" style="--team:${COLORS[unit.owner] || '#b58d60'}">${safe(unit.kind === 'hero' ? HEROES[unit.archetype].name : (UNITS[unit.kind] || BUILDINGS[unit.kind] || { name: unit.kind }).name)}</button>`).join(''));
  setMarkup('inventory', own && e.kind === 'hero' ? Array.from({ length: 6 }, (_, slot) => {
    const item = e.inventory[slot], def = ITEMS[item];
    return `<button data-item="${slot}" aria-pressed="${selectedItem === slot}" ${!item ? 'disabled' : ''} title="${safe(def ? `${def.description} Shift-click to drop.` : 'Empty inventory slot')}">${def ? safe(def.name) : '—'}</button>`;
  }).join('') : '');
  $('drop-item').hidden = !(own && e.kind === 'hero' && selectedItem !== null && e.inventory[selectedItem]);
  if (!own) { setMarkup('commands', ''); return; }
  let buttons = '';
  const button = (label, action, detail, attrs = '') => `<button data-action="${action}" ${attrs}>${label}${detail ? `<small>${detail}</small>` : ''}</button>`;
  if (e.type === 'unit') {
    if (!workersSelected || workerOrders === 'move') {
      if (workersSelected) buttons += button('Command', 'command', 'Move / gather / attack');
      buttons += button('March', 'move', 'M · then ground');
      buttons += button('Attack move', 'attackMove', 'A · enemy or ground');
      buttons += button('Stop', 'stop', 'S');
    }
    if (workersSelected && workerOrders === 'build')
      for (const [kind, def] of Object.entries(BUILDINGS)) buttons += button(def.name, `build:${kind}`, `${def.gold}g ${def.lumber}w`, `title="${safe(def.description)}"`);
    if (e.kind === 'hero' && (!workersSelected || workerOrders === 'move')) {
      const defs = HEROES[e.archetype].abilities;
      defs.forEach((ability, skill) => {
        buttons += button(`${['Q', 'W', 'E', 'R'][skill]} · ${ability.name}`, `cast:${skill}`, ability.passive ? `Passive ${e.skills[skill]}/3` : e.cds[skill] > 0 ? `${Math.ceil(e.cds[skill])}s cooldown` : `${ability.mana} mana · rank ${e.skills[skill]}`, `title="${safe(ability.description)}" ${ability.passive || !e.skills[skill] || e.cds[skill] > 0 ? 'disabled' : ''}`);
        if (e.points) buttons += button(`+ ${ability.name}`, `learn:${skill}`, null, `class="learn" ${e.skills[skill] >= (skill === 3 ? 1 : Math.min(3, Math.ceil(e.level / 2))) || (skill === 3 && e.level < 6) ? 'disabled' : ''}`);
      });
      if ((view.traders || [TRADER]).some(trader => Math.hypot(e.x - trader.x, e.z - trader.z) < 10))
        for (const [kind, item] of Object.entries(ITEMS)) buttons += button(item.name, `buy:${kind}`, `${item.gold} gold`, `title="${safe(item.description)}"`);
    }
  } else if (e.type === 'building' && !e.construction) {
    if (BUILDINGS[e.kind].trains.length) buttons += button('Set rally', 'rally', 'Then ground');
    for (const kind of BUILDINGS[e.kind].trains) buttons += button(kind === 'hero' ? 'Revive hero' : UNITS[kind].name, `train:${kind}`, `${UNITS[kind].gold}g ${UNITS[kind].lumber}w · ${UNITS[kind].supply} supply`);
    if (e.kind === 'keep') buttons += button('Army weapons', 'upgrade', `Rank ${view.players[view.you].upgrade}/3`);
  }
  setMarkup('commands', buttons);
}
$('selection-list').addEventListener('click', event => { const button = event.target.closest('[data-select]'); if (button) select([Number(button.dataset.select)]); });
$('inventory').addEventListener('click', event => {
  const button = event.target.closest('[data-item]'), hero = selectedEntities()[0];
  if (!button || hero?.kind !== 'hero') return;
  selectedItem = Number(button.dataset.item);
  if (event.shiftKey || ITEMS[hero.inventory[selectedItem]]?.effect)
    command({ action: event.shiftKey ? 'drop' : 'use', hero: hero.id, slot: selectedItem });
  else toast(ITEMS[hero.inventory[selectedItem]].description);
  renderSelection();
});
$('drop-item').addEventListener('click', () => {
  const hero = selectedEntities()[0];
  if (hero?.kind === 'hero' && selectedItem !== null) command({ action: 'drop', hero: hero.id, slot: selectedItem });
  selectedItem = null; renderSelection();
});
function action(value) {
  const [type, argument] = value.split(':'), first = selectedEntities()[0];
  if (type === 'attackMove') setMode({ action: type, label: 'Attack move' });
  if (type === 'move') setMode({ action: type, label: 'March' });
  if (type === 'command') setMode({ action: type, label: 'Move / attack / gather / pick up' });
  if (type === 'rally') setMode({ action: type, building: first.id, label: 'Set rally point' });
  if (type === 'stop') command({ action: type, ids: selectedUnits().map(e => e.id) });
  if (type === 'build') setMode({ action: 'build', kind: argument, label: `Build ${BUILDINGS[argument].name}` });
  if (type === 'cast') setMode({ action: 'cast', skill: Number(argument), hero: first.id, label: HEROES[first.archetype].abilities[Number(argument)].name });
  if (type === 'train') command({ action: 'train', building: first.id, kind: argument });
  if (type === 'upgrade') command({ action: 'upgrade', building: first.id });
  if (type === 'learn') command({ action: 'learn', hero: first.id, skill: Number(argument) });
  if (type === 'buy') command({ action: 'buy', hero: first.id, item: argument });
}
$('commands').addEventListener('click', event => { const button = event.target.closest('[data-action]'); if (button) action(button.dataset.action); });
$('worker-order-tabs').addEventListener('click', event => {
  const button = event.target.closest('[data-worker-orders]');
  if (!button) return;
  workerOrders = button.dataset.workerOrders;
  renderSelection();
});

const canvas = scene.renderer.domElement;
canvas.addEventListener('contextmenu', event => event.preventDefault());
canvas.addEventListener('wheel', event => {
  event.preventDefault();
  const before = scene.zoom;
  scene.zoom = Math.max(19, Math.min(95, scene.zoom + event.deltaY * 0.035));
  if (scene.zoom !== before && activePlay()) guide.mark('camera');
}, { passive: false });
canvas.addEventListener('pointerdown', event => {
  if (!view) return;
  if (event.button === 1) event.preventDefault();
  input.down(event, mode?.action);
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  const point = scene.point(event);
  if (view && point && event.pointerType === 'mouse' && !event.buttons) {
    hoverPosition = { clientX: event.clientX, clientY: event.clientY };
    updateResourceHover(point);
  }
  if (mode?.action === 'build' && point && view) {
    placementPoint = point;
    refreshPlacement();
  }
  const gesture = input.move(event);
  if (gesture?.type === 'pan') { scene.panPixels(gesture.dx, gesture.dy); if (activePlay()) guide.mark('camera'); }
  if (gesture?.type === 'pinch') { scene.pinchZoom(gesture.ratio, gesture.x, gesture.y); if (activePlay()) guide.mark('camera'); }
  if (gesture?.type === 'box') {
    const rect = $('selection-box'); rect.hidden = false;
    Object.assign(rect.style, { left: `${Math.min(gesture.x1, gesture.x2)}px`, top: `${Math.min(gesture.y1, gesture.y2)}px`, width: `${Math.abs(gesture.x1 - gesture.x2)}px`, height: `${Math.abs(gesture.y1 - gesture.y2)}px` });
  }
});
function contextualOrder(point, touch) {
    const units = selectedUnits(), target = scene.hit(point, touch);
    if (!units.length) return;
    if (target?.type === 'resource') {
      const workers = units.filter(e => e.kind === 'worker');
      if (workers.length) command({ action: 'gather', ids: workers.map(e => e.id), target: target.id });
      else toast('Select workers to gather.');
    } else if (target && !target.type) {
      const hero = units.find(e => e.kind === 'hero');
      if (hero) command({ action: 'pickup', ids: [hero.id], target: target.id });
    } else if (target?.owner === view.you && target.type === 'building' && target.construction) {
      const workers = units.filter(e => e.kind === 'worker');
      if (workers.length) command({ action: 'construct', ids: workers.map(e => e.id), target: target.id });
      else toast('Select a worker to resume construction.');
    } else if (target && target.team !== view.players[view.you].team) command({ action: 'attack', ids: units.map(e => e.id), target: target.id });
    else command({ action: 'move', ids: units.map(e => e.id), point });
}
canvas.addEventListener('pointerup', event => {
  const gesture = input.up(event); $('selection-box').hidden = true;
  if (!gesture || !view) return;
  const point = scene.point(event);
  if (!point) return;
  if (gesture.type === 'context') {
    if (mode) { setMode(null); return; }
    contextualOrder(point, false);
    return;
  }
  if (gesture.type === 'tap' && mode && mode.action !== 'selectArea') {
    const units = selectedUnits();
    if (mode.action === 'cast') command({ action: 'cast', hero: mode.hero, skill: mode.skill, point });
    else if (mode.action === 'build') {
      if (!mode.pending) {
        placementPoint = point;
        refreshPlacement();
        if (command({ action: 'build', kind: mode.kind, ids: units.filter(e => e.kind === 'worker').map(e => e.id), point }))
          mode.pending = connection.seq;
      }
      return;
    }
    else if (mode.action === 'command') contextualOrder(point, gesture.touch);
    else if (mode.action === 'rally') command({ action: 'rally', building: mode.building, point });
    else if (mode.action === 'move' && units.length) command({ action: 'move', ids: units.map(e => e.id), point });
    else if (mode.action === 'attackMove' && units.length) {
      const target = scene.hit(point, gesture.touch), ids = units.map(e => e.id);
      command(attackMoveOrder(ids, point, target, view.players[view.you].team));
    }
    setMode(null); return;
  }
  if (gesture.type === 'area') {
    const candidates = view.entities.filter(e => e.owner === view.you && e.type === 'unit' && !e.remembered).filter(e => {
      const p = scene.screenPoint(e);
      return p.x >= Math.min(gesture.x1, gesture.x2) && p.x <= Math.max(gesture.x1, gesture.x2) && p.y >= Math.min(gesture.y1, gesture.y2) && p.y <= Math.max(gesture.y1, gesture.y2);
    });
    select([...(gesture.additive ? selected : []), ...candidates.map(e => e.id)]);
    setMode(null);
  } else {
    const hit = scene.hit(point, gesture.touch);
    const matching = gesture.sameType && hit?.type === 'unit' && hit.owner === view.you ?
      view.entities.filter(e => e.type === 'unit' && e.owner === view.you && e.kind === hit.kind && !e.remembered && scene.screenPoint(e).visible).map(e => e.id) :
      hit?.type ? [hit.id] : [];
    select([...(gesture.additive ? selected : []), ...matching]);
  }
});
function updateResourceHover(point) {
  const hit = scene.hit(point), id = hit?.type === 'resource' ? hit.id : null;
  if (id !== hoveredResource) { hoveredResource = id; renderResources(); }
  canvas.style.cursor = id === null ? '' : 'pointer';
}
function clearResourceHover() {
  hoverPosition = null;
  canvas.style.cursor = '';
  if (hoveredResource !== null) { hoveredResource = null; renderResources(); }
}
function stopEdgePan() { scene.edge = { x: 0, z: 0 }; }
window.addEventListener('pointermove', event => {
  const active = view && $('lobby').hidden && $('welcome').hidden && !document.hidden && document.hasFocus() && !document.querySelector('dialog[open]') && !input.pointers.size && !(event.target instanceof Element && event.target.closest('#hud, #getting-started, button, input, select, textarea, a'));
  const rect = canvas.getBoundingClientRect();
  const x = event.clientX - rect.left, y = Math.max(0, event.clientY - rect.top);
  scene.edge = active && event.clientY >= 0 ? edgePan({
    clientX: x, clientY: y,
    pointerType: event.pointerType, buttons: event.buttons,
  }, rect.width, rect.height) : { x: 0, z: 0 };
});
window.addEventListener('pointerdown', stopEdgePan);
window.addEventListener('pointerout', event => { if (!event.relatedTarget) stopEdgePan(); });
canvas.addEventListener('pointerleave', clearResourceHover);
function cancelGesture() { input.reset(); $('selection-box').hidden = true; scene.keys.clear(); stopEdgePan(); clearResourceHover(); }
canvas.addEventListener('pointercancel', cancelGesture);
canvas.addEventListener('lostpointercapture', event => { if (input.pointers.has(event.pointerId)) cancelGesture(); });
window.addEventListener('keydown', event => {
  stopEdgePan(); clearResourceHover();
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName) || event.target.closest?.('#getting-started') || document.querySelector('dialog[open]')) return;
  if (!view || !$('welcome').hidden || !$('lobby').hidden) return;
  const key = event.key.toLowerCase(), units = selectedUnits(), first = selectedEntities()[0];
  if (event.key === 'Escape') { setMode(null); return; }
  if (key === ' ' || key === 'space') {
    event.preventDefault();
    const hero = view.entities.find(e => e.owner === view.you && e.kind === 'hero');
    if (hero) { scene.center(hero); select([hero.id]); if (activePlay()) guide.mark('camera'); }
    return;
  }
  if (/^[1-9]$/.test(key)) {
    event.preventDefault();
    if (event.ctrlKey) groups.set(key, [...selected]);
    else select((groups.get(key) || []).filter(id => view.entities.some(e => e.id === id)));
    return;
  }
  const skill = ['q', 'w', 'e', 'r'].indexOf(key);
  if (first?.kind === 'hero' && first.owner === view.you && skill >= 0) {
    event.preventDefault();
    if (first.skills[skill] && !HEROES[first.archetype].abilities[skill].passive) action(`cast:${skill}`);
    else toast('Learn an active skill before casting.');
    return;
  }
  if (key === 'a' && units.length) { event.preventDefault(); action('attackMove'); return; }
  if (key === 'm' && units.length) { event.preventDefault(); action('move'); return; }
  if (key === 's' && units.length) { event.preventDefault(); action('stop'); return; }
  if (event.key.startsWith('Arrow') || (!selected.length && ['w', 'a', 's', 'd'].includes(key))) { event.preventDefault(); scene.keys.add(event.key.startsWith('Arrow') ? event.key : key); }
});
window.addEventListener('keyup', event => { scene.keys.delete(event.key); scene.keys.delete(event.key.toLowerCase()); });
window.addEventListener('blur', cancelGesture);
window.addEventListener('resize', cancelGesture);
function chooseHero() {
  const hero = view?.entities.find(e => e.owner === view.you && e.kind === 'hero');
  if (hero) { select([hero.id]); scene.center(hero); if (activePlay()) guide.mark('camera'); }
  else toast('Your hero has fallen. Select the Oath Sanctuary to revive.');
}
function quickControl(event) {
  const button = event.target.closest('[data-quick]');
  if (!button || !view) return;
  const value = button.dataset.quick;
  if (value === 'command') setMode({ action: 'command', label: 'Move / attack / gather / pick up' });
  if (value === 'selectArea') setMode({ action: 'selectArea', label: 'Drag around your units' });
  if (value === 'cancel') setMode(null);
  if (value === 'hero') chooseHero();
  if (value === 'workers' || value === 'army') select(view.entities.filter(e => e.owner === view.you && e.type === 'unit' && (value === 'workers' ? e.kind === 'worker' : e.kind !== 'worker')).map(e => e.id));
  if (value === 'map') document.body.classList.toggle('show-minimap');
  if (value === 'stop' && selectedUnits().length) action('stop');
}
$('touch-controls').addEventListener('click', quickControl);
$('desktop-controls').addEventListener('click', quickControl);
$('hud-tabs').addEventListener('click', event => {
  const tab = event.target.closest('[data-tab]');
  if (!tab) return;
  $('hud').dataset.tab = tab.dataset.tab;
  document.body.classList.remove('hud-collapsed');
  document.querySelectorAll('#hud-tabs [data-tab]').forEach(button => button.setAttribute('aria-pressed', String(button === tab)));
  if (['hero', 'items'].includes(tab.dataset.tab)) chooseHero();
});
$('hud-collapse').addEventListener('click', () => document.body.classList.toggle('hud-collapsed'));
const touchDevice = matchMedia('(pointer: coarse)');
function layout() { document.body.classList.toggle('touch-layout', touchDevice.matches || innerWidth <= 900); }
layout(); window.addEventListener('resize', layout); touchDevice.addEventListener('change', layout);
document.addEventListener('visibilitychange', () => {
  cancelGesture();
  sound.visibility(document.hidden).catch(error => toast(`Audio could not resume: ${error.message}`));
  if (!document.hidden && connection.session) connection.ensureConnected().catch(error => toast(error.message));
});
window.addEventListener('pagehide', () => { if (touchDevice.matches) connection.suspend(); });
window.addEventListener('pageshow', event => { if (event.persisted && connection.session) connection.ensureConnected().catch(error => toast(error.message)); });
canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault();
  toast('Graphics context lost. The match may continue while graphics are restored.');
});
canvas.addEventListener('webglcontextrestored', () => {
  if (view) scene.setView(view);
  connection.ensureConnected().catch(error => toast(error.message));
});
function renderMinimap() {
  const canvas = $('minimap'), ctx = canvas.getContext('2d');
  const width = view.map?.width || SIZE, height = view.map?.height || SIZE;
  const scaleX = canvas.width / width, scaleZ = canvas.height / height;
  const gridWidth = width / CELL, gridHeight = height / CELL;
  ctx.fillStyle = '#15353e'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (view.map) {
    const image = ctx.createImageData(canvas.width, canvas.height);
    const colors = [[19, 45, 50], [66, 87, 74], [135, 146, 104]];
    for (let z = 0; z < canvas.height; z++) for (let x = 0; x < canvas.width; x++) {
      const fog = view.fog[Math.floor(z / canvas.height * gridHeight) * gridWidth + Math.floor(x / canvas.width * gridWidth)];
      const index = (z * canvas.width + x) * 4;
      image.data[index] = colors[fog][0]; image.data[index + 1] = colors[fog][1];
      image.data[index + 2] = colors[fog][2]; image.data[index + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
  } else for (let z = 0; z < GRID; z++) for (let x = 0; x < GRID; x++) {
    const value = view.fog[z * GRID + x];
    ctx.fillStyle = value === 0 ? '#132d32' : value === 1 ? '#42574a' : '#879268';
    ctx.fillRect(x * CELL * scaleX, z * CELL * scaleZ, CELL * scaleX, CELL * scaleZ);
  }
  for (const e of view.entities) {
    ctx.fillStyle = e.type === 'resource' ? e.kind === 'gold' ? '#e2c36e' : '#4e7955' : e.owner < 0 ? '#e06e52' : COLORS[e.owner];
    const size = e.type === 'building' ? 5 : e.kind === 'hero' ? 5 : 3;
    ctx.fillRect(e.x * scaleX - size / 2, e.z * scaleZ - size / 2, size, size);
  }
  ctx.strokeStyle = '#f2e7c6bb'; ctx.strokeRect(scene.target.x * scaleX - scene.zoom * scaleX * 0.42, scene.target.z * scaleZ - scene.zoom * scaleZ * 0.26, scene.zoom * scaleX * 0.84, scene.zoom * scaleZ * 0.52);
}
$('minimap').addEventListener('pointerdown', event => {
  const rect = event.currentTarget.getBoundingClientRect();
  scene.center({ x: (event.clientX - rect.left) / rect.width * (view?.map?.width || SIZE), z: (event.clientY - rect.top) / rect.height * (view?.map?.height || SIZE) });
  if (activePlay()) guide.mark('camera');
});

// Read-only diagnostics support repeatable browser playtests without granting game authority.
Object.defineProperty(window, 'redDragon', { value: Object.freeze({
  get state() { return view; }, get room() { return room; },
  performance: () => scene.performance(),
  presentation: () => scene.presentation(),
  screenPoint: id => { const e = view?.entities.find(e => e.id === id); return e ? scene.screenPoint(e) : null; },
}) });
$('loading').hidden = true;
