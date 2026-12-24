function base64(bytes) {
  if (typeof Buffer !== 'undefined') return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

export function packFog(visible, explored, compact = false) {
  const bytes = new Uint8Array(Math.ceil(visible.length / 4));
  let i = 0;
  for (; i + 3 < visible.length; i += 4)
    bytes[i >> 2] = (visible[i] ? 2 : explored[i] ? 1 : 0) |
      ((visible[i + 1] ? 2 : explored[i + 1] ? 1 : 0) << 2) |
      ((visible[i + 2] ? 2 : explored[i + 2] ? 1 : 0) << 4) |
      ((visible[i + 3] ? 2 : explored[i + 3] ? 1 : 0) << 6);
  for (; i < visible.length; i++)
    bytes[i >> 2] |= (visible[i] ? 2 : explored[i] ? 1 : 0) << ((i & 3) * 2);
  if (compact) {
    const runs = new Uint8Array(bytes.length);
    let used = 0;
    for (let offset = 0; offset < bytes.length;) {
      if (used + 2 > runs.length) return base64(bytes);
      let count = 1;
      while (count < 255 && offset + count < bytes.length && bytes[offset + count] === bytes[offset]) count++;
      runs[used++] = count; runs[used++] = bytes[offset]; offset += count;
    }
    if (1 + Math.ceil(used / 3) * 4 < Math.ceil(bytes.length / 3) * 4)
      return `~${base64(runs.subarray(0, used))}`;
  }
  return base64(bytes);
}

export function unpackFog(encoded, length) {
  if (typeof encoded !== 'string' || !Number.isSafeInteger(length) || length < 0 || length > 65536)
    throw new Error('Invalid fog data.');
  const compact = encoded.startsWith('~'), binary = atob(compact ? encoded.slice(1) : encoded);
  const size = Math.ceil(length / 4);
  let bytes;
  if (compact) {
    if (binary.length % 2 || binary.length > size) throw new Error('Invalid fog data length.');
    bytes = new Uint8Array(size);
    let offset = 0;
    for (let i = 0; i < binary.length; i += 2) {
      const count = binary.charCodeAt(i), value = binary.charCodeAt(i + 1);
      if (!count || offset + count > size) throw new Error('Invalid fog data length.');
      bytes.fill(value, offset, offset + count); offset += count;
    }
    if (offset !== size) throw new Error('Invalid fog data length.');
  } else {
    if (binary.length !== size) throw new Error('Invalid fog data length.');
  }
  const result = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    result[i] = ((bytes ? bytes[i >> 2] : binary.charCodeAt(i >> 2)) >> ((i & 3) * 2)) & 3;
    if (result[i] === 3) throw new Error('Invalid fog value.');
  }
  return result;
}
