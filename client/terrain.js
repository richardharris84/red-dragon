import { STARTS, land } from '../shared/content.js';
import { mapLand } from '../shared/islands.js';

export function surfaceHeight(x, z, map = null) {
  if (map) return mapLand(map, x, z) ? 0.15 : -0.3;
  if (!land(x, z)) return -0.3;
  const startDistance = Math.min(...STARTS.map(start => Math.hypot(x - start.x, z - start.z)));
  const interior = Math.max(0, Math.min(1, (startDistance - 18) / 10));
  const coast = Math.max(0, Math.min(1, (42 - Math.hypot(x - 48, z - 48)) / 9));
  const relief = 0.8 + Math.sin(x * 0.18) * Math.sin(z * 0.15) * 0.55 + Math.cos((x + z) * 0.11) * 0.25;
  return 0.15 + relief * interior * coast;
}
