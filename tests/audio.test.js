import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Soundscape } from '../client/audio.js';

let storage, context, Audio, error;
beforeEach(() => {
  storage = new Map(); error = vi.fn();
  vi.stubGlobal('localStorage', { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) });
  vi.stubGlobal('document', { hidden: false });
  context = {
    state: 'suspended', sampleRate: 10, destination: {},
    createGain: () => ({ gain: { value: 0 }, connect: vi.fn() }),
    createBuffer: () => ({ getChannelData: () => new Float32Array(30) }),
    createBufferSource: vi.fn(() => ({ connect: vi.fn(), start: vi.fn() })),
    createBiquadFilter: () => ({ frequency: { value: 0 }, connect: vi.fn() }),
    resume: vi.fn(async () => { context.state = 'running'; }),
    suspend: vi.fn(async () => { context.state = 'suspended'; }),
  };
  Audio = vi.fn(function () { return context; });
  vi.stubGlobal('window', { AudioContext: Audio });
});
afterEach(() => vi.unstubAllGlobals());

describe('default sound and sea ambience', () => {
  it('waits for activation, creates one ocean loop for rapid interactions, and obeys visibility', async () => {
    const sound = new Soundscape(error);
    expect(sound.enabled).toBe(true);
    expect(Audio).not.toHaveBeenCalled();
    await Promise.all([sound.unlock(), sound.unlock()]);
    expect(Audio).toHaveBeenCalledTimes(1);
    expect(context.createBufferSource).toHaveBeenCalledTimes(1);
    expect(context.state).toBe('running');
    document.hidden = true; await sound.visibility();
    expect(context.state).toBe('suspended');
    document.hidden = false; await sound.visibility();
    expect(context.state).toBe('running');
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
  it('surfaces storage and activation errors without automatically retrying every gesture', async () => {
    localStorage.getItem = () => { throw new Error('Blocked'); };
    const sound = new Soundscape(error);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not be read'));
    context.resume.mockRejectedValue(new Error('Audio blocked'));
    await expect(sound.unlock()).rejects.toThrow('Audio blocked');
    await sound.unlock();
    expect(context.resume).toHaveBeenCalledTimes(1);
    localStorage.setItem = () => { throw new Error('Blocked'); };
    await sound.toggle();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('could not be remembered'));
  });
});
