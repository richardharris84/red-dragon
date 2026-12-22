const STORAGE = 'red-dragon-audio-v1';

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
    }
    if (!this.context) return;
    const running = this.enabled && !document.hidden;
    if (running) await this.context.resume(); else await this.context.suspend();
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
