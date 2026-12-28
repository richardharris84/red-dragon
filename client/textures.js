import * as THREE from 'three';
import { SIZE, STARTS, TRADER } from '../shared/content.js';

export function paintedGround(map = null) {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d'), scaleX = canvas.width / (map?.width || SIZE), scaleZ = canvas.height / (map?.height || SIZE);
  ctx.fillStyle = '#73915c'; ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 380; i++) {
    const x = (Math.sin(i * 127.1) * 43758.54 % 1 + 1) % 1 * 512;
    const y = (Math.sin(i * 311.7) * 19283.13 % 1 + 1) % 1 * 512;
    const radius = 8 + i % 37;
    const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, i % 2 ? '#c1bd6c30' : '#365c4438'); gradient.addColorStop(1, '#48694400');
    ctx.fillStyle = gradient; ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
  }
  for (const island of map?.kind === 'fantasy' ? [] : map?.islands || [{ x: 48, z: 48 }]) {
    ctx.beginPath();
    for (let i = 0; i <= 192; i++) {
      const a = i / 192 * Math.PI * 2, r = (43 + 2 * Math.sin(a * 5)) * (map ? 1.5 : 1);
      const x = (island.x + Math.cos(a) * r) * scaleX, y = (island.z + Math.sin(a) * r) * scaleZ;
      if (!i) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = '#c9ba8d'; ctx.lineWidth = Math.min(scaleX, scaleZ) * 4; ctx.stroke();
  }
  ctx.lineCap = 'round';
  if (map?.kind === 'fantasy') for (const region of map.islands) {
    ctx.strokeStyle = '#b7a57788'; ctx.lineWidth = Math.min(scaleX, scaleZ) * 5;
    for (let i = 0; i < 3; i++) {
      const angle = -Math.PI / 2 + i * Math.PI * 2 / 3;
      ctx.beginPath(); ctx.moveTo(region.x * scaleX, region.z * scaleZ);
      ctx.lineTo((region.x + Math.cos(angle) * 50) * scaleX, (region.z + Math.sin(angle) * 50) * scaleZ);
      ctx.stroke();
    }
    ctx.beginPath(); ctx.moveTo(region.x * scaleX, region.z * scaleZ);
    ctx.lineTo(map.width * scaleX / 2, map.height * scaleZ / 2); ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(region.x * scaleX, (region.z - 11) * scaleZ, 5 * scaleX, 4 * scaleZ, 0, 0, Math.PI * 2);
    ctx.fillStyle = '#816d4b88'; ctx.fill();
  }
  for (const point of map ? [] : [...STARTS, TRADER]) {
    ctx.beginPath(); ctx.moveTo(point.x * scaleX, point.z * scaleZ);
    ctx.quadraticCurveTo((point.x * 0.6 + 48 * 0.4 + 2) * scaleX, (point.z * 0.4 + 48 * 0.6) * scaleZ, 48 * scaleX, 48 * scaleZ);
    ctx.strokeStyle = '#aaa07066'; ctx.lineWidth = scaleX * 2.4; ctx.stroke();
    ctx.strokeStyle = '#c3b08050'; ctx.lineWidth = scaleX * 1.1; ctx.stroke();
  }
  for (let i = 0; i < 3400; i++) {
    const x = (i * 193.17 % 512), y = (i * 97.31 % 512);
    ctx.fillStyle = i % 2 ? '#d1d39c23' : '#35583d20';
    ctx.fillRect(x, y, 1, 1.5);
  }
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  return texture;
}

export function paintedWater() {
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 256;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#35717a'; ctx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 32; i++) {
    ctx.beginPath();
    for (let x = 0; x <= 256; x += 4) {
      const y = i * 8 + Math.sin(x / 256 * Math.PI * 4 + i * 1.7) * 2;
      if (!x) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = i % 3 ? '#78b6b318' : '#143d4c22'; ctx.lineWidth = i % 2 ? 1 : 2; ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas); texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping; texture.repeat.set(28, 28);
  return texture;
}
