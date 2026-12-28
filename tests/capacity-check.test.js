import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { parseCapacityOptions, Peer, prepareWorkload, runCapacityCheck, tickWindows } from '../scripts/capacity-check.js';
import { createGame, supply } from '../server/simulation.js';

it('runs isolated socket clients and checkpoints, then removes its scratch database', async () => {
  const scratchDir = await mkdtemp(join(tmpdir(), 'red-dragon-capacity-test-'));
  try {
    const result = await runCapacityCheck({ durationMs: 1000, matchCount: 1, humansPerMatch: 2, scratchDir });
    expect(result).toMatchObject({ matchCount: 1, humansPerMatch: 2, humansByMatch: [2], participantsPerMatch: 6, participantsByMatch: [6], clients: 2 });
    expect(result.tickSamples).toBeGreaterThan(0);
    expect(result.simulationSamples).toBeGreaterThan(0);
    expect(result.checkpoints).toBeGreaterThan(0);
    expect(result.acknowledgedCommands).toBe(2);
    expect(result.survivingHumansByMatch).toEqual([2]);
    expect(result.rejectedCommands).toBe(0);
    expect(result.commandRejectionReasons).toEqual({});
    expect(result.snapshots).toBeGreaterThanOrEqual(2);
    expect(result.snapshotBytes).toBeGreaterThan(0);
    expect(result.wireBytes).toBeGreaterThan(0);
    expect(result.tickMs.p95).toBeGreaterThanOrEqual(0);
    expect(result.achievedTickRate).toBeGreaterThan(0);
    expect(await readdir(scratchDir)).toEqual([]);
  } finally {
    await rmdir(scratchDir);
  }
}, 60_000);

it('rejects invalid capacity-check limits before starting a server', async () => {
  await expect(runCapacityCheck({ durationMs: 0 })).rejects.toThrow('Duration');
  await expect(runCapacityCheck({ matchCount: 3 })).rejects.toThrow('Match count');
  await expect(runCapacityCheck({ humansPerMatch: 0 })).rejects.toThrow('Human count');
  await expect(runCapacityCheck({ humansPerMatch: 5 })).rejects.toThrow('Human count');
  await expect(runCapacityCheck({ matchCount: 1, secondMatchHumans: 1 })).rejects.toThrow('Second match human count');
  await expect(runCapacityCheck({ secondMatchHumans: 0 })).rejects.toThrow('Second match human count');
  await expect(runCapacityCheck({ computersPerHuman: 3 })).rejects.toThrow('Computer ratio');
  await expect(runCapacityCheck({ scenario: 'unknown' })).rejects.toThrow('scenario');
  expect(parseCapacityOptions(['--matches', '1', '--humans', '2'])).toMatchObject({ matchCount: 1, humansPerMatch: 2 });
  expect(parseCapacityOptions(['--matches', '2', '--humans', '4', '--second-humans', '1'])).toMatchObject({ humansPerMatch: 4, secondMatchHumans: 1 });
  expect(parseCapacityOptions(['--computers', '1', '--scenario', 'battle'])).toMatchObject({ computersPerHuman: 1, scenario: 'battle' });
  expect(() => parseCapacityOptions(['--matches', '1', '--matches', '2'])).toThrow('Usage');
  expect(() => parseCapacityOptions(['--matches'])).toThrow('Usage');
});

it('runs concurrent matches with different human counts', async () => {
  const result = await runCapacityCheck({ durationMs: 1000, matchCount: 2, humansPerMatch: 2, secondMatchHumans: 1, computersPerHuman: 2 });
  expect(result).toMatchObject({ matchCount: 2, humansPerMatch: null, humansByMatch: [2, 1], participantsPerMatch: null, participantsByMatch: [6, 3], clients: 3 });
}, 60_000);

it.each([
  { computersPerHuman: 1, scenario: 'economy', participants: 4, minimumCommands: 2 },
  { computersPerHuman: 2, scenario: 'battle', participants: 6, minimumCommands: 4 },
])('runs the $scenario workload with a 1:$computersPerHuman ratio', async options => {
  const result = await runCapacityCheck({ durationMs: 5000, matchCount: 1, humansPerMatch: 2, ...options });
  expect(result).toMatchObject({
    scenario: options.scenario, computersPerHuman: options.computersPerHuman, participantsPerMatch: options.participants,
  });
  expect(result.acknowledgedCommands).toBeGreaterThanOrEqual(2);
  expect(result.acknowledgedCommands + result.rejectedCommands).toBeGreaterThanOrEqual(options.minimumCommands);
  expect(result.commandLatencyMs).not.toBeNull();
}, 60_000);

it('supports a single human as the lowest capacity candidate', async () => {
  const result = await runCapacityCheck({ durationMs: 1000, matchCount: 1, humansPerMatch: 1, computersPerHuman: 1 });
  expect(result).toMatchObject({ humansPerMatch: 1, participantsPerMatch: 2, acknowledgedCommands: 1 });
}, 60_000);

it('builds a supply-valid battle fixture for each participant', async () => {
  const game = createGame([
    { name: 'Human', controller: 'human', hero: 'warden', team: 0, island: 0 },
    { name: 'Computer', controller: 'ai', hero: 'warden', team: 1, island: 0 },
  ], 42, { multiIsland: true });
  await prepareWorkload(game, 'battle');
  for (const player of game.players) {
    const own = game.entities.filter(entity => entity.owner === player.id);
    expect(own.filter(entity => entity.kind === 'worker')).toHaveLength(8);
    expect(own.filter(entity => entity.kind === 'guard' || entity.kind === 'ranger')).toHaveLength(8);
    expect(own.filter(entity => entity.kind === 'barracks')).toHaveLength(1);
    expect(supply(game, player.id).used).toBeLessThanOrEqual(supply(game, player.id).cap);
  }
});

it('reports complete tick windows without treating a partial tail as a failure', () => {
  const timestamps = Array.from({ length: 195 }, (_, i) => i * 50);
  expect(tickWindows(timestamps, 0, 10_400)).toEqual([1, 0.95]);
});

it('reports stale command rejections while failing on unexpected errors', () => {
  const socket = new EventEmitter();
  socket.readyState = 1;
  socket.send = () => {};
  const peer = new Peer(socket);
  const message = value => socket.emit('message', Buffer.from(JSON.stringify(value)));
  peer.command({ action: 'stop', ids: [1] });
  message({ type: 'error', message: 'Select your own living units.' });
  message({ type: 'ack', seq: 1, ok: false });
  expect(peer.failure).toBeNull();
  expect(peer.pending.size).toBe(0);
  expect(peer.rejections).toEqual(['Select your own living units.']);
  peer.command({ action: 'stop', ids: [2] });
  message({ type: 'ack', seq: 2, ok: true });
  expect(peer.acks).toBe(1);
  peer.command({ action: 'stop', ids: [3] });
  message({ type: 'error', message: 'Unexpected failure.' });
  expect(peer.failure.message).toContain('Unexpected failure.');
});
