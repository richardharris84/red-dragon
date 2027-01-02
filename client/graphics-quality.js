export function initialGraphicsQuality(saved, connection) {
  if (saved !== null && !['high', 'medium', 'low'].includes(saved))
    throw new Error('Invalid graphics preference.');
  if (saved !== null) return saved;
  const downlink = connection?.downlink;
  const estimated = Number.isFinite(downlink) && downlink > 0;
  if (connection?.saveData || ['slow-2g', '2g'].includes(connection?.effectiveType) || (estimated && downlink < 1.5))
    return 'low';
  if (connection?.effectiveType === '3g' || (estimated && downlink < 5)) return 'medium';
  return 'high';
}
