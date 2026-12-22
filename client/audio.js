const STORAGE = 'red-dragon-audio-v1';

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
    try {
      const saved = localStorage.getItem(STORAGE);
      if (saved !== null && !['true', 'false'].includes(saved)) throw new Error('Invalid audio preference.');
      if (saved !== null) this.enabled = saved === 'true';
    } catch { onError('Your audio preference could not be read. Use the menu to mute sound.'); }
  }
  async unlock() {
    if (this.attempted || !this.enabled) return;
    this.attempted = true;
    await this.sync();
  }
  async toggle() {
    this.enabled = !this.enabled;
    try { localStorage.setItem(STORAGE, String(this.enabled)); }
    catch { this.onError('Your sound preference could not be remembered.'); }
    await this.sync();
    return this.enabled;
  }
  async sync() {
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
      this.musicReady = heroicMusic(this.context).then(buffer => {
        const music = this.context.createBufferSource(), musicGain = this.context.createGain();
        music.buffer = buffer; music.loop = true; musicGain.gain.value = 0.28;
        music.connect(musicGain); musicGain.connect(this.master); music.start();
      });
    }
    if (!this.context) return;
    const running = this.enabled && !document.hidden;
    if (running) await this.context.resume(); else await this.context.suspend();
    await this.musicReady;
    if (running !== (this.enabled && !document.hidden)) await this.sync();
  }
  play(kind) {
    if (!this.enabled || this.context?.state !== 'running') return;
    const notes = kind === 'level' ? [392, 494, 587] : kind === 'order' ? [196, 294] : [440];
    const now = this.context.currentTime;
    notes.forEach((frequency, index) => {
      const oscillator = this.context.createOscillator(), envelope = this.context.createGain();
      oscillator.type = 'sine'; oscillator.frequency.value = frequency;
      const at = now + index * 0.07;
      envelope.gain.setValueAtTime(0, at); envelope.gain.linearRampToValueAtTime(0.35, at + 0.015);
      envelope.gain.exponentialRampToValueAtTime(0.001, at + 0.22);
      oscillator.connect(envelope); envelope.connect(this.master); oscillator.start(at); oscillator.stop(at + 0.24);
      oscillator.onended = () => { oscillator.disconnect(); envelope.disconnect(); };
    });
  }
  async visibility() {
    if (this.context) await this.sync();
  }
}
