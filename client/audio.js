import introAmbienceUrl from './assets/audio/intro-ambience.ogg?url';
import battleAmbienceUrl from './assets/audio/battle-ambience.ogg?url';
import sword1Url from './assets/audio/sword-1.ogg?url';
import sword2Url from './assets/audio/sword-2.ogg?url';
import sword3Url from './assets/audio/sword-3.ogg?url';
import scabbardUrl from './assets/audio/scabbard.ogg?url';
import club1Url from './assets/audio/club-1.ogg?url';
import club2Url from './assets/audio/club-2.ogg?url';
import towerUrl from './assets/audio/tower.ogg?url';
import buildingHitUrl from './assets/audio/building-hit.ogg?url';
import victory1Url from './assets/audio/victory-1.ogg?url';
import victory2Url from './assets/audio/victory-2.ogg?url';

const STORAGE = 'red-dragon-audio-v1';

async function introMusic(context) {
  const rate = Math.min(context.sampleRate, 22050), beat = 60 / 80;
  const buffer = context.createBuffer(1, Math.ceil(32 * beat * rate), rate), samples = buffer.getChannelData(0);
  const note = (midi, at, beats, level, voice) => {
    const frequency = 440 * 2 ** ((midi - 69) / 12), duration = beats * beat, start = Math.round(at * beat * rate);
    for (let i = 0; i < Math.min(Math.ceil(duration * rate), samples.length - start); i++) {
      const time = i / rate, phase = 2 * Math.PI * frequency * time;
      const envelope = Math.max(0, Math.min(1, time / (voice === 'choir' ? 0.1 : 0.008), (duration - time) / 0.08));
      const tone = voice === 'piano' ? (Math.sin(phase) + 0.3 * Math.sin(phase * 2) + 0.12 * Math.sin(phase * 3)) * Math.exp(-time * 3.5) :
        voice === 'choir' ? (Math.sin(phase * 0.998) + Math.sin(phase * 1.002) + 0.3 * Math.sin(phase * 3)) * 0.5 :
          voice === 'horn' ? (Math.sin(phase) + 0.45 * Math.sin(phase * 2) + 0.18 * Math.sin(phase * 3)) * 0.65 :
          Math.sin(phase) + 0.12 * Math.sin(phase * 2);
      samples[start + i] += tone * envelope * level;
    }
  };
  const drum = (kind, at) => {
    const duration = kind === 'kick' ? 0.45 : kind === 'snare' ? 0.2 : 0.065, start = Math.round(at * beat * rate);
    for (let i = 0; i < Math.min(Math.ceil(duration * rate), samples.length - start); i++) {
      const time = i / rate, noise = Math.sin(i * 12.9898 + at) * Math.sin(i * 78.233 + at * 2);
      const tone = kind === 'kick' ? Math.sin(2 * Math.PI * (44 * time + 3.8 * (1 - Math.exp(-time * 32)))) :
        kind === 'snare' ? noise * 0.8 + Math.sin(2 * Math.PI * 180 * time) * 0.2 : noise;
      const decay = kind === 'kick' ? 12 : kind === 'snare' ? 24 : 70;
      const level = kind === 'kick' ? 0.72 : kind === 'snare' ? 0.43 : 0.075;
      samples[start + i] += tone * Math.min(1, time / 0.003) * Math.exp(-time * decay) * level;
    }
  };
  const chords = [[50, 53, 57], [50, 53, 57], [46, 50, 53], [43, 46, 50],
    [50, 53, 57], [53, 57, 60], [46, 50, 53], [45, 49, 52]];
  const accents = [69, 65, 70, 67, 72, 69, 65, 73];
  for (const [bar, chord] of chords.entries()) {
    await new Promise(resolve => setTimeout(resolve, 0));
    const at = bar * 4;
    if (bar === 0 || bar === 4) note(62, at, 2.5, 0.17, 'horn');
    for (const step of [0, 1.5, 2.75]) chord.forEach(pitch => note(pitch, at + step, 0.8, 0.065, 'piano'));
    for (const step of [0, 2]) chord.forEach(pitch => note(pitch + 12, at + step, 1.7, 0.04, 'choir'));
    note(accents[bar], at + 3.5, 0.45, 0.065, 'piano');
    for (const step of [0, 1.75, 2.5]) {
      note(chord[0] - 24, at + step, 0.9, 0.19, 'bass');
      drum('kick', at + step);
    }
    for (const step of [1, 3]) drum('snare', at + step);
    for (let step = 0; step < 8; step++) drum('hat', at + step / 2 + (step % 2 ? 0.06 : 0));
  }
  for (let i = 0; i < samples.length; i++) {
    const edge = Math.min(1, i / (rate * 0.1), (samples.length - 1 - i) / (rate * 0.1));
    samples[i] = Math.tanh(samples[i]) * 0.85 * edge;
  }
  return buffer;
}

async function heroicMusic(context) {
  const rate = Math.min(context.sampleRate, 22050), beat = 60 / 84;
  const buffer = context.createBuffer(1, Math.ceil(32 * beat * rate), rate), samples = buffer.getChannelData(0);
  const note = (midi, at, beats, level, voice) => {
    const frequency = 440 * 2 ** ((midi - 69) / 12), duration = beats * beat, start = Math.round(at * beat * rate);
    for (let i = 0; i < Math.min(Math.ceil(duration * rate), samples.length - start); i++) {
      const time = i / rate, phase = 2 * Math.PI * frequency * time;
      const envelope = Math.min(1, time / 0.035, (duration - time) / 0.12);
      const tone = voice === 'pluck' ? Math.sin(phase) * Math.exp(-time * 5) :
        voice === 'lead' ? (Math.sin(phase) + 0.24 * Math.sin(phase * 2) + 0.08 * Math.sin(phase * 3)) :
          (Math.sin(phase) + Math.sin(phase * 1.002)) * 0.5;
      samples[start + i] += tone * Math.max(0, envelope) * level;
    }
  };
  const chords = [[50, 57, 62, 65], [46, 53, 58, 62], [53, 60, 65, 69], [48, 55, 60, 64],
    [43, 50, 55, 58], [50, 57, 62, 65], [46, 53, 58, 62], [45, 52, 57, 61]];
  const melody = [[74, 77, 76, 69], [70, 74, 77, 74], [77, 81, 79, 77], [76, 72, 74, 76],
    [79, 77, 74, 70], [74, 81, 77, 76], [77, 74, 70, 74], [73, 76, 69, 73]];
  for (const [bar, chord] of chords.entries()) {
    await new Promise(resolve => setTimeout(resolve, 0));
    chord.forEach(pitch => note(pitch, bar * 4, 4, 0.035, 'pad'));
    melody[bar].forEach((pitch, step) => note(pitch, bar * 4 + step, step === 3 ? 0.8 : 0.85, 0.18, 'lead'));
    for (let step = 0; step < 8; step++) note(chord[step % chord.length] + 12, bar * 4 + step / 2, 0.4, 0.075, 'pluck');
    for (let step = 0; step < 4; step++) {
      note(chord[0] - 12, bar * 4 + step, 0.7, 0.1, 'pluck');
      const start = Math.round((bar * 4 + step) * beat * rate);
      for (let i = 0; i < Math.min(Math.ceil(rate * 0.16), samples.length - start); i++) {
        const time = i / rate, envelope = Math.min(1, time / 0.006) * Math.exp(-time * 32);
        const drum = step % 2 ? Math.sin(i * 12.9898) * Math.sin(i * 78.233) : Math.sin(2 * Math.PI * (70 * time + 2 * (1 - Math.exp(-time * 25))));
        samples[start + i] += drum * envelope * 0.07;
      }
    }
  }
  return buffer;
}

export class Soundscape {
  constructor(onError) {
    this.onError = onError;
    this.enabled = true;
    this.musicMode = 'intro';
    this.tracks = new Map();
    this.buffers = new Map();
    this.bufferLoads = new Map();
    try {
      const saved = localStorage.getItem(STORAGE);
      if (saved !== null && !['true', 'false'].includes(saved)) throw new Error('Invalid audio preference.');
      if (saved !== null) this.enabled = saved === 'true';
    } catch { onError('Your audio preference could not be read. Use the menu to mute sound.'); }
  }
  async unlock() {
    if (!this.enabled) return;
    await this.sync();
  }
  async toggle() {
    this.enabled = !this.enabled;
    try { localStorage.setItem(STORAGE, String(this.enabled)); }
    catch { this.onError('Your sound preference could not be remembered.'); }
    await this.sync();
    return this.enabled;
  }
  async setInMatch(inMatch) {
    const mode = inMatch ? 'battle' : 'intro';
    if (mode === this.musicMode) return;
    this.musicMode = mode;
    if (this.context) await this.sync();
  }
  async prepare() {
    if (!this.enabled) return;
    this.ensureContext();
    await this.ensureTrack('intro').ready;
  }
  ensureContext() {
    if (this.enabled && !this.context) {
      const Audio = window.AudioContext || window.webkitAudioContext;
      if (!Audio) throw new Error('This browser does not support Web Audio.');
      this.context = new Audio();
      this.master = this.context.createGain(); this.master.gain.value = 0.12;
      this.master.connect(this.context.destination);
      const buffer = this.context.createBuffer(1, this.context.sampleRate * 3, this.context.sampleRate);
      const samples = buffer.getChannelData(0);
      for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * 0.22;
      const ocean = this.context.createBufferSource(), filter = this.context.createBiquadFilter();
      ocean.buffer = buffer; ocean.loop = true; filter.type = 'lowpass'; filter.frequency.value = 380;
      ocean.connect(filter); filter.connect(this.master); ocean.start();
    }
  }
  async loadAsset(url) {
    if (this.buffers.has(url)) return this.buffers.get(url);
    if (this.bufferLoads.has(url)) return this.bufferLoads.get(url);
    if (!window.location || typeof fetch !== 'function' || typeof this.context.decodeAudioData !== 'function') return null;
    const promise = (async () => {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Sound asset returned ${response.status}.`);
      const encoded = await response.arrayBuffer();
      const buffer = await this.context.decodeAudioData(encoded);
      this.buffers.set(url, buffer);
      return buffer;
    })();
    this.bufferLoads.set(url, promise);
    try { return await promise; }
    catch {
      this.bufferLoads.delete(url);
      if (!this.assetErrorReported) {
        this.assetErrorReported = true;
        this.onError('Some sound assets could not be loaded. Original audio remains available.');
      }
      return null;
    }
  }
  preloadEffects() {
    const urls = [sword1Url, sword2Url, sword3Url, scabbardUrl, club1Url, club2Url,
      towerUrl, buildingHitUrl, victory1Url, victory2Url];
    for (const url of urls) void this.loadAsset(url);
  }
  ensureTrack(mode) {
    if (!this.tracks.has(mode)) {
      const gain = this.context.createGain();
      gain.gain.value = 0; gain.connect(this.master);
      const track = { gain, ready: null };
      this.tracks.set(mode, track);
      track.ready = (mode === 'intro' ? introMusic : heroicMusic)(this.context).then(buffer => {
        const music = this.context.createBufferSource();
        music.buffer = buffer; music.loop = true;
        music.connect(gain); music.start();
        const url = mode === 'intro' ? introAmbienceUrl : battleAmbienceUrl;
        void this.loadAsset(url).then(realBuffer => {
          if (!realBuffer) return;
          const source = this.context.createBufferSource();
          const ambienceGain = this.context.createGain();
          ambienceGain.gain.value = 0.25;
          source.buffer = realBuffer; source.loop = true;
          source.connect(ambienceGain); ambienceGain.connect(gain); source.start();
          track.realSource = source;
        });
      });
      this.preloadEffects();
    }
    return this.tracks.get(mode);
  }
  async sync() {
    this.ensureContext();
    if (!this.context) return;
    const mode = this.musicMode;
    if (this.enabled) this.ensureTrack(mode);
    const running = this.enabled && !document.hidden;
    if (running) await this.context.resume(); else await this.context.suspend();
    await this.tracks.get(mode)?.ready;
    for (const [mode, track] of this.tracks) {
      track.gain.gain.cancelScheduledValues(this.context.currentTime);
      track.gain.gain.setTargetAtTime(mode === this.musicMode ? 0.28 : 0, this.context.currentTime, 0.12);
    }
    if (running !== (this.enabled && !document.hidden)) await this.sync();
  }
  play(kind) {
    if (!this.enabled || this.context?.state !== 'running') return;
    const now = this.context.currentTime;
    const clips = {
      catapult: [club1Url, club2Url],
      tower: [towerUrl],
      buildingHit: [buildingHitUrl],
      battle: [sword1Url, sword2Url, sword3Url],
      level: [victory1Url, victory2Url],
      order: [scabbardUrl],
      select: [scabbardUrl],
    };
    const urls = clips[kind];
    if (urls?.length) {
      const url = urls[Math.floor(Math.random() * urls.length)];
      const buffer = this.buffers.get(url);
      if (buffer) {
        const source = this.context.createBufferSource();
        const gain = this.context.createGain();
        gain.gain.value = kind === 'battle' ? 0.42 : kind === 'buildingHit' ? 0.48 : kind === 'catapult' ? 0.46 : 0.38;
        source.buffer = buffer;
        source.connect(gain); gain.connect(this.master); source.start();
        source.onended = () => { source.disconnect(); gain.disconnect(); };
        return;
      }
    }
    const sweep = (startFrequency, endFrequency, duration, level, type, delay = 0) => {
      const oscillator = this.context.createOscillator(), envelope = this.context.createGain();
      const at = now + delay;
      oscillator.type = type; oscillator.frequency.setValueAtTime(startFrequency, at);
      oscillator.frequency.exponentialRampToValueAtTime(endFrequency, at + duration);
      envelope.gain.setValueAtTime(0, at); envelope.gain.linearRampToValueAtTime(level, at + 0.01);
      envelope.gain.exponentialRampToValueAtTime(0.001, at + duration);
      oscillator.connect(envelope); envelope.connect(this.master); oscillator.start(at); oscillator.stop(at + duration + 0.02);
      oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
    };
    if (kind === 'catapult') {
      sweep(105, 38, 0.38, 0.55, 'sawtooth');
      sweep(520, 155, 0.2, 0.24, 'triangle', 0.04);
    } else if (kind === 'tower') {
      sweep(1180, 360, 0.13, 0.26, 'triangle');
      sweep(440, 220, 0.16, 0.18, 'sine', 0.035);
    } else if (kind === 'buildingHit') {
      sweep(170, 52, 0.3, 0.42, 'sawtooth');
      sweep(560, 190, 0.18, 0.2, 'triangle', 0.025);
    } else {
      const notes = kind === 'level' ? [392, 494, 587] : kind === 'order' ? [196, 294] : kind === 'battle' ? [115, 370] : [440];
      notes.forEach((frequency, index) => sweep(frequency, frequency * 0.94, 0.22, 0.35, kind === 'battle' ? 'triangle' : 'sine', index * 0.07));
    }
  }
  async visibility() {
    if (this.context) await this.sync();
  }
}
