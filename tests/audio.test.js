import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Soundscape } from '../client/audio.js';

let storage, context, Audio, error;
beforeEach(() => {
  storage = new Map(); error = vi.fn();
  vi.stubGlobal('localStorage', { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
  vi.stubGlobal('document', { hidden: false });
  context = {
    state: 'suspended', sampleRate: 10, currentTime: 0, destination: {},
    createGain: () => ({ gain: {
      value: 0, cancelScheduledValues: vi.fn(), setTargetAtTime: vi.fn(),
      setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn(),
    }, connect: vi.fn(), disconnect: vi.fn() }),
    createOscillator: vi.fn(() => ({
      type: 'sine', frequency: { value: 0, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
      connect: vi.fn(), disconnect: vi.fn(), start: vi.fn(), stop: vi.fn(),
    })),
    createBuffer: vi.fn((channels, length, sampleRate) => {
      const samples = new Float32Array(length);
      return { sampleRate, duration: length / sampleRate, getChannelData: () => samples };
    }),
    createBufferSource: vi.fn(() => ({ connect: vi.fn(), start: vi.fn() })),
    createBiquadFilter: () => ({ frequency: { value: 0 }, connect: vi.fn() }),
    resume: vi.fn(async () => { context.state = 'running'; }),
    suspend: vi.fn(async () => { context.state = 'suspended'; }),
  };
  Audio = vi.fn(function () { return context; });
  vi.stubGlobal('window', { AudioContext: Audio });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

describe('default sound and sea ambience', () => {
  it('prepares the intro even when autoplay remains blocked', async () => {
    context.resume.mockImplementation(() => new Promise(() => {}));
    const sound = new Soundscape(error);
    void sound.unlock();
    await sound.prepare();
    expect(sound.tracks.get('intro')).toBeDefined();
    expect(context.createBufferSource).toHaveBeenCalledTimes(2);
    expect(context.state).toBe('suspended');
  });
  it('yields the first interaction before composing music and never duplicates pending initialization', async () => {
    vi.useFakeTimers();
    const sound = new Soundscape(error);
    const activation = sound.unlock(), retry = sound.unlock();
    expect(context.createBufferSource).toHaveBeenCalledTimes(1);
    await vi.runAllTimersAsync();
    await Promise.all([activation, retry]);
    expect(context.createBufferSource).toHaveBeenCalledTimes(2);
  });
  it('waits for activation, creates one ocean and music loop for rapid interactions, and obeys visibility', async () => {
    const sound = new Soundscape(error);
    expect(sound.enabled).toBe(true);
    expect(Audio).not.toHaveBeenCalled();
    await Promise.all([sound.unlock(), sound.unlock()]);
    expect(Audio).toHaveBeenCalledTimes(1);
    expect(context.createBufferSource).toHaveBeenCalledTimes(2);
    const sources = context.createBufferSource.mock.results.map(result => result.value);
    expect(sources.every(source => source.loop && source.start.mock.calls.length === 1)).toBe(true);
    expect(context.state).toBe('running');
    document.hidden = true; await sound.visibility();
    expect(context.state).toBe('suspended');
    document.hidden = false; await sound.visibility();
    expect(context.state).toBe('running');
    expect(context.createBufferSource).toHaveBeenCalledTimes(2);
  });
  it('produces a finite non-silent intro score without clipping or a discontinuous loop seam', async () => {
    context.sampleRate = 8000;
    const sound = new Soundscape(error);
    await sound.unlock();
    const music = context.createBufferSource.mock.results[1].value.buffer;
    const samples = music.getChannelData(0);
    let peak = 0, energy = 0, seamPeak = 0, finite = true;
    for (const sample of samples) { finite &&= Number.isFinite(sample); peak = Math.max(peak, Math.abs(sample)); energy += sample * sample; }
    const seamSamples = Math.ceil(music.sampleRate * 0.005);
    for (let i = 0; i < seamSamples; i++) seamPeak = Math.max(seamPeak, Math.abs(samples[i]), Math.abs(samples[samples.length - 1 - i]));
    expect(finite).toBe(true);
    expect(peak).toBeLessThan(1);
    expect(Math.sqrt(energy / samples.length)).toBeGreaterThan(0.03);
    expect(seamPeak).toBeLessThan(0.06);
    expect(music.duration).toBeGreaterThan(20);
    expect(samples.byteLength).toBeLessThan(2500000);
  });
  it('crossfades distinct intro and battle scores and reuses both when returning to the intro', async () => {
    const sound = new Soundscape(error);
    await sound.unlock();
    const intro = sound.tracks.get('intro');
    await sound.setInMatch(true);
    const battle = sound.tracks.get('battle');
    expect(context.createBufferSource).toHaveBeenCalledTimes(3);
    const buffers = context.createBufferSource.mock.results.slice(1).map(result => result.value.buffer);
    expect(buffers[0].duration).not.toBe(buffers[1].duration);
    expect(intro.gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.12);
    expect(battle.gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.28, 0, 0.12);
    await sound.setInMatch(false);
    expect(intro.gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.28, 0, 0.12);
    expect(battle.gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.12);
    expect(context.createBufferSource).toHaveBeenCalledTimes(3);
    expect(Audio).toHaveBeenCalledTimes(1);
  });
  it('uses the latest screen during pending composition without duplicate tracks or unmuting', async () => {
    context.sampleRate = 10;
    const sound = new Soundscape(error);
    const activation = sound.unlock(), battle = sound.setInMatch(true), intro = sound.setInMatch(false);
    await sound.toggle();
    await Promise.all([activation, battle, intro]);
    expect(context.createBufferSource).toHaveBeenCalledTimes(3);
    expect(sound.tracks.get('intro').gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0.28, 0, 0.12);
    expect(sound.tracks.get('battle').gain.gain.setTargetAtTime).toHaveBeenLastCalledWith(0, 0, 0.12);
    expect(sound.enabled).toBe(false);
    expect(context.state).toBe('suspended');
  });
  it('remembers mute and does not unlock it on a later interaction or foreground', async () => {
    const sound = new Soundscape(error);
    await sound.toggle();
    const returning = new Soundscape(error);
    expect(returning.enabled).toBe(false);
    await returning.unlock(); await returning.visibility();
    expect(Audio).not.toHaveBeenCalled();
    await returning.toggle();
    expect(context.state).toBe('running');
    expect(new Soundscape(error).enabled).toBe(true);
  });
  it('keeps rapid mute authoritative while activation is pending', async () => {
    let finish;
    context.resume.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const sound = new Soundscape(error), activation = sound.unlock();
    await sound.toggle(); finish(); await activation;
    expect(sound.enabled).toBe(false);
    expect(context.suspend).toHaveBeenCalled();
  });
  it('plays distinct catapult, tower and building-impact cues', async () => {
    const sound = new Soundscape(error);
    await sound.unlock();
    context.createOscillator.mockClear();
    sound.play('catapult'); sound.play('tower'); sound.play('buildingHit');
    const oscillators = context.createOscillator.mock.results.map(result => result.value);
    expect(oscillators.map(oscillator => oscillator.type)).toContain('sawtooth');
    expect(oscillators.map(oscillator => oscillator.type)).toContain('triangle');
    expect(oscillators).toHaveLength(6);
    expect(oscillators.every(oscillator => oscillator.start.mock.calls.length === 1 && oscillator.stop.mock.calls.length === 1)).toBe(true);
  });
  it('loads curated Ogg effects and uses a real sample for battle playback', async () => {
    window.location = {};
    context.decodeAudioData = vi.fn(async encoded => ({ encoded, duration: 0.5 }));
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(1),
    })));
    const sound = new Soundscape(error);
    await sound.unlock();
    await vi.waitFor(() => expect(sound.buffers.size).toBeGreaterThan(0));
    context.createBufferSource.mockClear();
    context.createOscillator.mockClear();
    sound.play('battle');
    expect(context.createBufferSource).toHaveBeenCalledTimes(1);
    expect(context.createOscillator).not.toHaveBeenCalled();
  });
  it('keeps music playing and adds ambience even if loading completes while muted', async () => {
    window.location = {};
    let finishAmbience;
    const pendingAmbience = new Promise(resolve => { finishAmbience = resolve; });
    const response = { ok: true, arrayBuffer: async () => new ArrayBuffer(1) };
    context.decodeAudioData = vi.fn(async () => ({ duration: 16 }));
    vi.stubGlobal('fetch', vi.fn(url => url.includes('intro-ambience') ? pendingAmbience : Promise.resolve(response)));
    const sound = new Soundscape(error);
    await sound.unlock();
    const music = context.createBufferSource.mock.results[1].value;
    await sound.toggle();
    finishAmbience(response);
    await vi.waitFor(() => expect(sound.tracks.get('intro').realSource).toBeDefined());
    expect(context.state).toBe('suspended');
    expect(music.loop).toBe(true);
    expect(music.start).toHaveBeenCalledTimes(1);
    const ambience = sound.tracks.get('intro').realSource;
    expect(ambience.loop).toBe(true);
    expect(ambience.start).toHaveBeenCalledTimes(1);
    await sound.toggle();
    expect(context.state).toBe('running');
    expect(sound.tracks.get('intro').realSource).toBe(ambience);
  });
  it('reports failed asset loads once and continues using synthesized cues', async () => {
    window.location = {};
    context.decodeAudioData = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })));
    const sound = new Soundscape(error);
    await sound.unlock();
    await vi.waitFor(() => expect(error).toHaveBeenCalledTimes(1));
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Original audio remains available'));
    sound.play('battle');
    expect(context.createOscillator).toHaveBeenCalled();
  });
  it('retries rejected activation on a later interaction without duplicating sources', async () => {
    localStorage.getItem = () => { throw new Error('Blocked'); };
    const sound = new Soundscape(error);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
    context.resume.mockRejectedValueOnce(new Error('Audio blocked'));
    await expect(sound.unlock()).rejects.toThrow('Audio blocked');
    await sound.unlock();
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(context.state).toBe('running');
    expect(context.createBufferSource).toHaveBeenCalledTimes(2);
    localStorage.setItem = () => { throw new Error('Blocked'); };
    await sound.toggle();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not be remembered'));
  });
  it('retries a pending autoplay activation during a subsequent interaction', async () => {
    let finish;
    context.resume.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const sound = new Soundscape(error), autoplay = sound.unlock();
    await sound.unlock();
    expect(context.resume).toHaveBeenCalledTimes(2);
    expect(context.state).toBe('running');
    expect(context.createBufferSource).toHaveBeenCalledTimes(2);
    finish(); await autoplay;
    expect(context.createBufferSource).toHaveBeenCalledTimes(2);
  });
});
