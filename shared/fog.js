export function packFog(visible, explored) {
  const bytes = new Uint8Array(Math.ceil(visible.length / 4));
  let i = 0;
  for (; i + 3 < visible.length; i += 4)
    bytes[i >> 2] = (visible[i] ? 2 : explored[i] ? 1 : 0) |
      ((visible[i + 1] ? 2 : explored[i + 1] ? 1 : 0) << 2) |
      ((visible[i + 2] ? 2 : explored[i + 2] ? 1 : 0) << 4) |
      ((visible[i + 3] ? 2 : explored[i + 3] ? 1 : 0) << 6);
  for (; i < visible.length; i++)
    bytes[i >> 2] |= (visible[i] ? 2 : explored[i] ? 1 : 0) << ((i & 3) * 2);
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer).toString('base64');
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export function unpackFog(encoded, length) {
  if (typeof encoded !== 'string' || !Number.isSafeInteger(length) || length < 0 || length > 65536)
    throw new Error('Invalid fog data.');
  const binary = atob(encoded);
  if (binary.length !== Math.ceil(length / 4)) throw new Error('Invalid fog data length.');
  const result = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    result[i] = (binary.charCodeAt(i >> 2) >> ((i & 3) * 2)) & 3;
    if (result[i] === 3) throw new Error('Invalid fog value.');
  }
  return result;
}
