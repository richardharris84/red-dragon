import { COLORS, HEROES, MAX_HUMANS, HUMAN_LOBBY_SLOTS } from '../shared/content.js';

export function renderLobbyPanel($, room, features, safe) {
  $('queue-status').hidden = !room.queuePosition;
  $('queue-status').textContent = room.queuePosition ? `Waiting for a match slot · position ${room.queuePosition}. Wait time varies.` : '';
  $('cancel-queue').hidden = !room.queuePosition || room.you !== room.creator;
  const ratioSupported = room.multi && features.includes('computer-ratio');
  $('countdown-help').hidden = !room.multi || !features.includes('auto-start-v1');
  $('computer-ratio-label').hidden = !ratioSupported;
  $('computer-ratio').disabled = room.you !== room.creator;
  $('computer-ratio').value = String(room.computersPerHuman ?? '');
  $('map-choice-label').hidden = !room.multi || !features.includes('fantasy-map-v1');
  $('map-choice').disabled = room.you !== room.creator;
  $('map-choice').value = room.mapKind || 'islands';
  if (room.multi) {
    const humanCount = room.slots.slice(0, HUMAN_LOBBY_SLOTS).filter(slot => slot.controller === 'human').length;
    $('lobby-description').textContent = humanCount > MAX_HUMANS ?
      `You are ${room.slots[room.you].name} · At most ${MAX_HUMANS} humans can start. Extra players must leave.` :
      `You are ${room.slots[room.you].name} · Each human has a starting region. The host can assign human alliances.`;
    const creator = room.you === room.creator;
    const automatic = features.includes('auto-start-v1');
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
        ${human && features.includes('races-v1') ? `<label>Race<select data-slot="${index}" data-field="race" ${index !== room.you ? 'disabled' : ''}>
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
      ${slot.controller === 'human' && features.includes('races-v1') ? `<label>Race<select data-slot="${i}" data-field="race" ${i !== room.you ? 'disabled' : ''}>
        <option value="human" ${slot.race !== 'elf' ? 'selected' : ''}>Human</option><option value="elf" ${slot.race === 'elf' ? 'selected' : ''}>Elf</option>
      </select></label>` : ''}
      <label>Alliance<select data-slot="${i}" data-field="team" ${!creator ? 'disabled' : ''}>
        ${[0, 1, 2].map(team => `<option value="${team}" ${slot.team === team ? 'selected' : ''}>Team ${team + 1}</option>`).join('')}
      </select></label>
      ${slot.controller === 'ai' ? `<label>AI difficulty<select data-slot="${i}" data-field="difficulty" ${!creator || !features.includes('ai-difficulty') ? 'disabled' : ''}>
        <option value="easy" ${slot.difficulty === 'easy' ? 'selected' : ''}>Easy</option><option value="normal" ${slot.difficulty !== 'easy' ? 'selected' : ''}>Normal</option>
      </select></label>` : ''}
    </article>`).join('');
  for (const id of ['ready-button', 'top-ready-button']) $(id).textContent = room.slots[room.you].ready ? 'Unready' : 'Ready';
  $('start-button').hidden = !creator || Boolean(room.queuePosition);
}
