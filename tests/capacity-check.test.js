import { mkdtemp, readdir, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { parseCapacityOptions, runCapacityCheck } from '../scripts/capacity-check.js';

it('runs isolated socket clients and checkpoints, then removes its scratch database', async () => {
  const scratchDir = await mkdtemp(join(tmpdir(), 'red-dragon-capacity-test-'));
  try {
    const result = await runCapacityCheck({ durationMs: 1000, matchCount: 1, humansPerMatch: 2, scratchDir });
    expect(result).toMatchObject({ matchCount: 1, humansPerMatch: 2, participantsPerMatch: 6, clients: 2 });
    expect(result.tickSamples).toBeGreaterThan(0);
    expect(result.simulationSamples).toBeGreaterThan(0);
    expect(result.checkpoints).toBeGreaterThan(0);
    expect(result.acknowledgedCommands).toBe(2);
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
  await expect(runCapacityCheck({ humansPerMatch: 9 })).rejects.toThrow('Human count');
  expect(parseCapacityOptions(['--matches', '1', '--humans', '2'])).toMatchObject({ matchCount: 1, humansPerMatch: 2 });
  expect(() => parseCapacityOptions(['--matches', '1', '--matches', '2'])).toThrow('Usage');
  expect(() => parseCapacityOptions(['--matches'])).toThrow('Usage');
});
