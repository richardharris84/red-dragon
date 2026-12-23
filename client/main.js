import './style.css';
import { Battlefield } from './scene.js';
import { Connection } from './network.js';
import { PointerInput, edgePan } from './input.js';
import { Soundscape } from './audio.js';
import { askJosh } from './josh.js';
import cinzelLicenseUrl from './assets/fonts/Cinzel-OFL.txt?url';
import dmSansLicenseUrl from './assets/fonts/DM-Sans-OFL.txt?url';
import { Guidance, availableTips, tipText, TOPICS } from './guidance.js';
import { SIZE, GRID, CELL, COLORS, TRADER, BUILDINGS, UNITS, HEROES, ITEMS } from '../shared/content.js';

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
const resourceNames = { gold: 'Gold deposit', lumber: 'Timber grove' };
const input = new PointerInput();
const sound = new Soundscape(toast);
const guide = new Guidance(toast);
const groups = new Map();
const commanderNameKey = 'red-dragon-commander-name-v1';
function toast(message) {
  $('toast').textContent = message; $('toast').hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6500);
}
const graphicsKey = 'red-dragon-graphics-v1';
try {
  const saved = localStorage.getItem(graphicsKey);
  if (saved !== null && !['low', 'medium'].includes(saved)) throw new Error('Invalid graphics preference.');
  $('quality').value = matchMedia('(pointer: coarse)').matches ? 'low' : saved || 'medium';
} catch { toast('Your graphics preference could not be read. Use the graphics selector to choose a quality.'); }
const scene = new Battlefield($('world'), toast, { cinematic: true, quality: $('quality').value });
let joshRequest = null;
$('ask-josh-button').addEventListener('click', () => $('josh').showModal());
$('close-josh').addEventListener('click', () => $('josh').close());
$('josh').addEventListener('close', () => joshRequest?.abort());
$('josh-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (joshRequest) return;
  const request = new AbortController();
  joshRequest = request;
  $('josh-submit').disabled = true; $('josh-form').setAttribute('aria-busy', 'true');
  $('josh-error').textContent = ''; $('josh-art').hidden = true;
  $('josh-message').textContent = 'Josh is thinking... Replies time out after 10 seconds.';
  try {
    const reply = await askJosh($('server-url').value.trim(), $('josh-question').value.trim(), request.signal);
    if (!request.signal.aborted) {
      $('josh-message').textContent = reply.message; $('josh-art').textContent = reply.art; $('josh-art').hidden = false;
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
const connection = new Connection(receive, (status, live) => {
  if (!live) guide.disconnect();
  $('connection').classList.toggle('live', live);
  $('connection').replaceChildren(Object.assign(document.createElement('i'), {}), document.createTextNode(` ${status}`));
  if (!live && view) { $('battle-banner').textContent = 'Connection lost. The match pauses on disconnect detection. Reconnecting…'; $('battle-banner').hidden = false; }
}, message => {
  $('setup-error').textContent = message; toast(message);
});
const configured = import.meta.env.VITE_SERVER_URL;
$('server-url').value = connection.session?.server || configured || (['localhost', '127.0.0.1'].includes(location.hostname) ? `ws://${location.hostname}:3001/ws` : '');
if (!$('server-url').value) {
  $('setup-error').textContent = 'Game server not configured. This site needs a running WSS game server; enter its address in Connection settings.';
  document.querySelector('.server-settings').open = true;
}
$('resume-button').hidden = !connection.session;
$('forget-button').hidden = !connection.session;
const inviteCode = new URL(location.href).searchParams.get('room');
if (inviteCode) $('room-code').value = inviteCode.toUpperCase().slice(0, 6);
function describeHero() { $('hero-description').textContent = HEROES[$('hero-select').value].title; }
describeHero(); $('hero-select').addEventListener('change', describeHero);
async function enter(type) {
  $('setup-error').textContent = '';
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
    await connection.open($('server-url').value.trim());
    if (type === 'create') connection.send({ type, name, hero, mode: $('mode').value });
    else {
      const code = $('room-code').value.trim().toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) { toast('Enter a six-character room code.'); return; }
      connection.send({ type, code, name, hero });
    }
  } catch (error) { $('setup-error').textContent = error.message; toast(error.message); }
}
$('create-button').addEventListener('click', () => enter('create'));
$('join-button').addEventListener('click', () => enter('join'));
$('resume-button').addEventListener('click', () => enter('resume'));
$('forget-button').addEventListener('click', () => {
  if (!confirm('Forget this browser’s reconnect key? This does not delete the server match. Your human slot will remain reserved and cannot be reclaimed without its key.')) return;
  connection.forget(); $('resume-button').hidden = true; $('forget-button').hidden = true;
});
function receive(message) {
  if (message.type === 'ack') { guide.ack(message.seq, message.ok); return; }
  if (message.type === 'session') guide.disconnect();
  if (message.type === 'session') { $('resume-button').hidden = false; $('forget-button').hidden = false; }
  if (message.type === 'left' || message.type === 'abandoned') {
    guide.disconnect();
    room = null; view = null; selected = [];
    outcomeSeen = null; $('outcome').hidden = true; document.body.classList.remove('show-outcome');
    hoveredResource = null; renderResources(); scene.edge = { x: 0, z: 0 };
    $('lobby').hidden = true; $('welcome').hidden = false; $('hud').hidden = true; $('resources').hidden = true;
    $('match-title').hidden = false; $('battle-banner').hidden = true; $('resume-button').hidden = true;
    $('forget-button').hidden = true; $('touch-controls').hidden = true;
    document.body.classList.remove('in-match'); setMode(null); input.reset();
    scene.reset();
    sound.setInMatch(false).catch(error => toast(`Music unavailable: ${error.message}. Retry from Menu.`));
    if (message.message) toast(message.message);
    return;
  }
  if (message.type !== 'lobby' && message.type !== 'state') return;
  sound.setInMatch(message.type === 'state').catch(error => toast(`Music unavailable: ${error.message}. Retry from Menu.`));
  room = message.room;
  const commanderName = room.slots[room.you].name;
  if ($('player-name').value !== commanderName) { $('player-name').value = commanderName; rememberCommanderName(commanderName); }
  $('welcome').hidden = true;
  $('lobby').hidden = message.type !== 'lobby';
  $('hud').hidden = message.type !== 'state';
  document.body.classList.toggle('in-match', message.type === 'state');
  $('touch-controls').hidden = message.type !== 'state';
  if (message.type === 'lobby') renderLobby();
  else {
    view = message.state;
    scene.setView(view);
    guide.observe(view, room.code);
    select(selected.filter(id => view.entities.some(e => e.id === id)), false);
    $('resources').hidden = false; $('match-title').hidden = true;
    const player = view.players[view.you];
    $('resources').innerHTML = `<span>◆ ${Math.floor(player.gold)} <small>GOLD</small></span><span>♣ ${Math.floor(player.lumber)} <small>LUMBER</small></span><span>${player.supply.used}/${player.supply.cap} <small>SUPPLY</small></span>`;
    $('game-clock').textContent = `${String(Math.floor(view.tick / 1200)).padStart(2, '0')}:${String(Math.floor(view.tick / 20) % 60).padStart(2, '0')}`;
    const missing = room.missing.map(i => room.slots[i].name).join(', ');
    $('battle-banner').hidden = !room.paused && view.winner === null && !player.eliminated;
    $('battle-banner').textContent = room.fault || (view.winner !== null ? view.winner === -1 ? 'The island falls silent. Draw.' : view.winner === player.team ? 'VICTORY — The island is yours.' : 'DEFEAT — Another banner claims the island.' : player.eliminated ? 'Your stronghold has fallen. Watching your team.' : `MATCH PAUSED — Waiting for ${missing}. Slots are reserved indefinitely.`);
    if (message.needsSync && room.recovered) toast('Restored from the last durable checkpoint. Recent actions may have rolled back.');
    if (view.winner !== null && outcomeSeen !== room.code) {
      outcomeSeen = room.code;
      const won = view.winner === player.team;
      $('outcome-title').textContent = view.winner === -1 ? 'The island rests' : won ? 'Victory is yours' : 'Your oath endures';
      $('outcome-description').textContent = view.winner === -1 ? 'No banner claims these shores. Another voyage awaits.' :
        won ? 'Your alliance stands triumphant beneath the crimson wings.' : 'Another banner claims the island. Return wiser, commander.';
      $('outcome').hidden = false; document.body.classList.add('show-outcome'); scene.celebrate(true);
      if (won) sound.play('level');
    }
    renderMinimap();
  }
}
function renderLobby() {
  $('lobby-code').textContent = room.code;
  $('lobby-description').textContent = `${room.mode === 'ffa' ? '1v1v1 · Three-way free-for-all' : '2v1 · Unequal alliances'} · You are ${room.slots[room.you].name}`;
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
      <label>Alliance<select data-slot="${i}" data-field="team" ${!creator ? 'disabled' : ''}>
        ${[0, 1, 2].map(team => `<option value="${team}" ${slot.team === team ? 'selected' : ''}>Team ${team + 1}</option>`).join('')}
      </select></label>
      ${slot.controller === 'ai' ? `<label>AI difficulty<select data-slot="${i}" data-field="difficulty" ${!creator || !connection.features.includes('ai-difficulty') ? 'disabled' : ''}>
        <option value="easy" ${slot.difficulty === 'easy' ? 'selected' : ''}>Easy</option><option value="normal" ${slot.difficulty !== 'easy' ? 'selected' : ''}>Normal</option>
      </select></label>` : ''}
    </article>`).join('');
  $('ready-button').textContent = room.slots[room.you].ready ? 'Unready' : 'Ready';
  $('start-button').hidden = !creator;
}
$('slots').addEventListener('change', event => {
  const element = event.target, index = Number(element.dataset.slot), field = element.dataset.field;
  const slot = room.slots[index];
  if (field === 'hero' && index === room.you) connection.send({ type: 'profile', name: slot.name, hero: element.value });
  else connection.send({ type: 'configure', slot: index, controller: field === 'controller' ? element.value : slot.controller, hero: field === 'hero' ? element.value : slot.hero, team: field === 'team' ? Number(element.value) : slot.team, ...(connection.features.includes('ai-difficulty') ? { difficulty: field === 'difficulty' ? element.value : slot.difficulty || 'easy' } : {}) });
});
$('ready-button').addEventListener('click', () => connection.send({ type: 'ready', ready: !room.slots[room.you].ready }));
$('start-button').addEventListener('click', () => connection.send({ type: 'start' }));
$('invite-button').addEventListener('click', async () => {
  const url = new URL(location.href); url.searchParams.set('room', room.code);
  try { await navigator.clipboard.writeText(url.href); toast('Invite link copied. Your private reconnect key is not included.'); }
  catch { toast(`Room code: ${room.code}. Clipboard unavailable; share the site and code.`); }
});
function abandon() {
  if (!room) return;
  if (room.you !== room.creator && room.status === 'lobby') { connection.send({ type: 'leave' }); return; }
  if (room.you !== room.creator) { toast('Only the original room creator can abandon the saved match.'); return; }
  if (confirm('Permanently delete this room and its saved game for everyone? This cannot be undone.')) connection.send({ type: 'abandon' });
}
$('abandon-lobby').addEventListener('click', abandon);
$('abandon-button').addEventListener('click', () => { abandon(); $('menu').close(); });
$('resign-button').addEventListener('click', () => {
  if (confirm('Resign and eliminate your forces from this match?')) connection.send({ type: 'resign' });
  $('menu').close();
});
$('help-button').addEventListener('click', () => $('help').showModal());
$('close-help').addEventListener('click', () => $('help').close());
$('menu-button').addEventListener('click', () => { $('menu-room').textContent = room ? `Room ${room.code} · ${room.slots[room.you].name}` : 'No active room'; $('menu').showModal(); });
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
  sound.unlock().catch(error => toast(`Audio unavailable: ${error.message}. Retry from Menu.`));
}
window.addEventListener('pointerdown', unlockAudio);
window.addEventListener('keydown', unlockAudio);
$('tip-dismiss').addEventListener('click', () => { guide.dismiss(); renderGuide(0); });
$('tip-hide').addEventListener('click', () => { guide.hide(); renderGuide(0); });
$('tips-button').addEventListener('click', () => { guide.hide(!guide.hidden); renderGuide(0); });
$('tips-reset').addEventListener('click', () => { guide.reset(); renderGuide(0); toast('Beginner tips and action progress reset.'); });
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
  if (changed) selectedItem = null;
  selected = next; scene.setSelection(selected); renderSelection();
  if (changed) sound.play('select');
  if (changed && next.length && user && activePlay()) guide.mark('select');
}
function selectedEntities() { return view ? selected.map(id => view.entities.find(e => e.id === id)).filter(Boolean) : []; }
function selectedUnits() { return selectedEntities().filter(e => e.owner === view.you && e.type === 'unit'); }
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
  $('order-mode').hidden = !mode;
  $('order-mode').textContent = mode ? `${mode.label} — click a target · right-click / Escape to cancel` : '';
  scene.ghost.visible = Boolean(mode?.action === 'build');
  document.querySelectorAll('#touch-controls button').forEach(button => button.setAttribute('aria-pressed', String(mode?.action === button.dataset.quick)));
}
function command(value) {
  if (!view || room.paused || room.status !== 'running') { toast('The match must be active and all human players connected.'); return; }
  if (connection.command(value)) { sound.play('order'); guide.sent(connection.seq, value.action); }
}
function renderSelection() {
  if (!view) return;
  renderResources();
  $('drop-item').hidden = true;
  const entities = selectedEntities(), e = entities[0];
  const own = e?.owner === view.you;
  if (!e) {
    const player = view.players[view.you];
    $('selection-summary').innerHTML = `<h3>Your island awaits</h3><p>Select workers to gather and build. Right-click to give orders.</p><p>${player.heroDead ? 'Your hero has fallen. Select the Oath Sanctuary to revive.' : 'Space centers your hero. A + click orders attack-move.'}</p>`;
    setMarkup('selection-list', ''); setMarkup('inventory', ''); setMarkup('commands', '');
    return;
  }
  const name = e.kind === 'hero' ? HEROES[e.archetype].name : (BUILDINGS[e.kind] || UNITS[e.kind] || { name: resourceNames[e.kind] }).name;
  $('selection-summary').innerHTML = `<h3>${safe(name)} ${e.kind === 'hero' ? `<small>· Level ${e.level}</small>` : entities.length > 1 ? `<small>+${entities.length - 1}</small>` : ''}</h3>
    <p>${e.type === 'resource' ? `${Math.floor(e.amount)} ${e.kind} remaining` : `${Math.ceil(e.hp)} / ${e.maxHp} health ${e.construction ? `· Building: ${Math.ceil(e.construction)}s` : ''}`}${e.remembered ? ' · Last seen, not live' : ''}</p>
    ${e.type !== 'resource' ? `<div class="meter"><i style="width:${Math.max(0, e.hp / e.maxHp * 100)}%"></i></div>` : ''}
    ${e.kind === 'hero' ? `<div class="meter mana"><i style="width:${e.mana / e.maxMana * 100}%"></i></div><p>${Math.floor(e.mana)} mana ${own ? `· ${e.level < 10 ? `${e.xp}/${e.level * 100} XP` : 'Maximum level'} · ${e.points} skill points` : ''}</p>` : ''}
    ${own && e.queue?.length ? `<p>${e.queue.map(q => `${safe(q.kind === 'upgrade' ? 'Army upgrade' : UNITS[q.kind].name)} ${Math.ceil(q.remaining)}s`).join(' / ')}</p>` : ''}`;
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
    buttons += button('Attack move', 'attackMove', 'A · then target');
    buttons += button('Stop', 'stop', 'S');
    if (entities.some(unit => unit.kind === 'worker'))
      for (const [kind, def] of Object.entries(BUILDINGS)) buttons += button(def.name, `build:${kind}`, `${def.gold}g ${def.lumber}w`, `title="${safe(def.description)}"`);
    if (e.kind === 'hero') {
      const defs = HEROES[e.archetype].abilities;
      defs.forEach((ability, skill) => {
        buttons += button(`${['Q', 'W', 'E', 'R'][skill]} · ${ability.name}`, `cast:${skill}`, ability.passive ? `Passive ${e.skills[skill]}/3` : e.cds[skill] > 0 ? `${Math.ceil(e.cds[skill])}s cooldown` : `${ability.mana} mana · rank ${e.skills[skill]}`, `title="${safe(ability.description)}" ${ability.passive || !e.skills[skill] || e.cds[skill] > 0 ? 'disabled' : ''}`);
        if (e.points) buttons += button(`+ ${ability.name}`, `learn:${skill}`, null, `class="learn" ${e.skills[skill] >= (skill === 3 ? 1 : Math.min(3, Math.ceil(e.level / 2))) || (skill === 3 && e.level < 6) ? 'disabled' : ''}`);
      });
      if (Math.hypot(e.x - TRADER.x, e.z - TRADER.z) < 10)
        for (const [kind, item] of Object.entries(ITEMS)) buttons += button(item.name, `buy:${kind}`, `${item.gold} gold`, `title="${safe(item.description)}"`);
    }
  } else if (e.type === 'building' && !e.construction) {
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
  if (type === 'stop') command({ action: type, ids: selectedUnits().map(e => e.id) });
  if (type === 'build') setMode({ action: 'build', kind: argument, label: `Build ${BUILDINGS[argument].name}` });
  if (type === 'cast') setMode({ action: 'cast', skill: Number(argument), hero: first.id, label: HEROES[first.archetype].abilities[Number(argument)].name });
  if (type === 'train') command({ action: 'train', building: first.id, kind: argument });
  if (type === 'upgrade') command({ action: 'upgrade', building: first.id });
  if (type === 'learn') command({ action: 'learn', hero: first.id, skill: Number(argument) });
  if (type === 'buy') command({ action: 'buy', hero: first.id, item: argument });
}
$('commands').addEventListener('click', event => { const button = event.target.closest('[data-action]'); if (button) action(button.dataset.action); });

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
  input.down(event, mode?.action);
  canvas.setPointerCapture(event.pointerId);
});
canvas.addEventListener('pointermove', event => {
  const point = scene.point(event);
  if (view && point && event.pointerType === 'mouse' && !event.buttons) {
    const hit = scene.hit(point), id = hit?.type === 'resource' ? hit.id : null;
    if (id !== hoveredResource) { hoveredResource = id; renderResources(); }
    canvas.style.cursor = id === null ? '' : 'pointer';
  }
  if (mode?.action === 'build' && point) scene.ghost.position.set(point.x, 0.5, point.z);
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
    else if (mode.action === 'build') command({ action: 'build', kind: mode.kind, ids: units.filter(e => e.kind === 'worker').map(e => e.id), point });
    else if (mode.action === 'command') contextualOrder(point, gesture.touch);
    else if (units.length) command({ action: 'attackMove', ids: units.map(e => e.id), point });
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
    select(hit?.type ? [...(gesture.additive ? selected : []), hit.id] : []);
  }
});
function clearResourceHover() {
  canvas.style.cursor = '';
  if (hoveredResource !== null) { hoveredResource = null; renderResources(); }
}
function stopEdgePan() { scene.edge = { x: 0, z: 0 }; }
window.addEventListener('pointermove', event => {
  const active = view && !document.hidden && document.hasFocus() && !document.querySelector('dialog[open]') && !input.pointers.size && !(event.target instanceof Element && event.target.closest('button, input, select, textarea, a'));
  scene.edge = active ? edgePan(event, innerWidth, innerHeight) : { x: 0, z: 0 };
  if (scene.edge.x || scene.edge.z) clearResourceHover();
});
window.addEventListener('pointerdown', stopEdgePan);
window.addEventListener('pointerout', event => { if (!event.relatedTarget) stopEdgePan(); });
canvas.addEventListener('pointerleave', clearResourceHover);
function cancelGesture() { input.reset(); $('selection-box').hidden = true; scene.keys.clear(); stopEdgePan(); clearResourceHover(); }
canvas.addEventListener('pointercancel', cancelGesture);
canvas.addEventListener('lostpointercapture', event => { if (input.pointers.has(event.pointerId)) cancelGesture(); });
window.addEventListener('keydown', event => {
  stopEdgePan(); clearResourceHover();
  if (['INPUT', 'SELECT', 'TEXTAREA'].includes(event.target.tagName) || document.querySelector('dialog[open]')) return;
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
$('touch-controls').addEventListener('click', event => {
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
});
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
  if (!touchDevice.matches || !connection.session) return;
  if (document.hidden) connection.suspend();
  else connection.ensureConnected().catch(error => toast(error.message));
});
window.addEventListener('pagehide', () => { if (touchDevice.matches) connection.suspend(); });
window.addEventListener('pageshow', event => { if (event.persisted && connection.session) connection.ensureConnected().catch(error => toast(error.message)); });
canvas.addEventListener('webglcontextlost', event => {
  event.preventDefault(); connection.suspend();
  toast('Graphics context lost. Your match is paused; restoring graphics will reconnect your slot.');
});
canvas.addEventListener('webglcontextrestored', () => {
  if (view) scene.setView(view);
  connection.ensureConnected().catch(error => toast(error.message));
});
function renderMinimap() {
  const canvas = $('minimap'), ctx = canvas.getContext('2d'), scale = canvas.width / SIZE;
  ctx.fillStyle = '#15353e'; ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let z = 0; z < GRID; z++) for (let x = 0; x < GRID; x++) {
    const value = view.fog[z * GRID + x];
    ctx.fillStyle = value === 0 ? '#132d32' : value === 1 ? '#42574a' : '#879268';
    ctx.fillRect(x * CELL * scale, z * CELL * scale, CELL * scale, CELL * scale);
  }
  for (const e of view.entities) {
    ctx.fillStyle = e.type === 'resource' ? e.kind === 'gold' ? '#e2c36e' : '#4e7955' : e.owner < 0 ? '#e06e52' : COLORS[e.owner];
    const size = e.type === 'building' ? 5 : e.kind === 'hero' ? 5 : 3;
    ctx.fillRect(e.x * scale - size / 2, e.z * scale - size / 2, size, size);
  }
  ctx.strokeStyle = '#f2e7c6bb'; ctx.strokeRect(scene.target.x * scale - scene.zoom * scale * 0.42, scene.target.z * scale - scene.zoom * scale * 0.26, scene.zoom * scale * 0.84, scene.zoom * scale * 0.52);
}
$('minimap').addEventListener('pointerdown', event => {
  const rect = event.currentTarget.getBoundingClientRect();
  scene.center({ x: (event.clientX - rect.left) / rect.width * SIZE, z: (event.clientY - rect.top) / rect.height * SIZE });
  if (activePlay()) guide.mark('camera');
});

// Read-only diagnostics support repeatable browser playtests without granting game authority.
Object.defineProperty(window, 'redDragon', { value: Object.freeze({
  get state() { return view; }, get room() { return room; },
  performance: () => scene.performance(),
  presentation: () => scene.presentation(),
  screenPoint: id => { const e = view?.entities.find(e => e.id === id); return e ? scene.screenPoint(e) : null; },
}) });
