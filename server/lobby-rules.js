import { MAX_HUMANS, HUMAN_LOBBY_SLOTS } from '../shared/content.js';

export function startError(service, runtime) {
  const room = runtime.data;
  if (runtime.fault) return runtime.fault;
  if (room.game) return 'This match has already started.';
  const connected = new Set(service.sockets(room.code).map(([, peer]) => peer.slot));
  if (room.multi) {
    const humans = room.slots.slice(0, HUMAN_LOBBY_SLOTS).map((slot, index) => ({ slot, index })).filter(({ slot }) => slot.controller === 'human');
    if (humans.length > MAX_HUMANS) return `At most ${MAX_HUMANS} humans can start a match. Extra players must leave.`;
    if (!humans.length || humans.some(({ index }) => !connected.has(index))) return 'All humans must be connected.';
    if (![1, 2].includes(room.computersPerHuman)) return 'The host must choose a human-to-computer ratio.';
  } else {
    if (room.slots.some(slot => slot.controller === 'open' || (slot.controller === 'human' && !slot.ready)))
      return 'Fill every slot and have all human players ready.';
    if (room.slots.some((slot, index) => slot.controller === 'human' && !connected.has(index)))
      return 'All humans must be connected.';
    const teams = new Set(room.slots.map(slot => slot.team));
    if ((room.mode === 'ffa' && teams.size !== 3) || (room.mode === 'teams' && teams.size !== 2))
      return 'Use three distinct teams for FFA or two teams for 2v1.';
  }
  return null;
}
export function countdownError(service, runtime) {
  const error = service.startError(runtime);
  if (error) return error;
  const room = runtime.data;
  const humans = room.slots.slice(0, HUMAN_LOBBY_SLOTS).filter(slot => slot.controller === 'human');
  if (humans.length < MAX_HUMANS && room.slots.slice(0, HUMAN_LOBBY_SLOTS).some((slot, index) =>
    slot.controller === 'human' && index !== room.creator && !slot.ready)) return 'Guests must be ready for an early countdown.';
  return null;
}
