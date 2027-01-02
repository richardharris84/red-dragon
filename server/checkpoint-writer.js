import { Worker } from 'node:worker_threads';

export class CheckpointWriter {
  constructor(path, onFailure) {
    const execArgv = process.execArgv.filter((arg, index, args) =>
      arg !== '--input-type' && !arg.startsWith('--input-type=') && args[index - 1] !== '--input-type');
    this.worker = new Worker(new URL('./checkpoint-worker.js', import.meta.url), { workerData: { path }, execArgv });
    this.pending = new Map();
    this.nextId = 0;
    this.onFailure = onFailure;
    this.ready = new Promise((resolve, reject) => { this.resolveReady = resolve; this.rejectReady = reject; });
    // Direct GameService users receive startup failures through onFailure instead.
    this.ready.catch(() => {});
    this.worker.on('message', message => {
      if (message.type === 'ready') {
        if (!this.closing) this.worker.unref();
        this.resolveReady();
        return;
      }
      const callback = this.pending.get(message.id);
      if (!callback) return;
      this.pending.delete(message.id);
      callback(message.error ? new Error(message.error) : null, message.written);
    });
    this.worker.on('error', error => this.fail(error));
    this.worker.on('exit', code => {
      this.exitCode = code;
      if (!this.closing || code !== 0) this.fail(new Error(`Checkpoint worker exited with code ${code}.`));
    });
  }
  fail(error) {
    if (this.failure) return;
    this.failure = error;
    this.rejectReady(error);
    for (const callback of this.pending.values()) callback(error);
    this.pending.clear();
    this.onFailure(error);
  }
  write(room, revision, metrics, eventDay, callback) {
    if (this.failure) throw this.failure;
    if (this.closing) throw new Error('Checkpoint worker is closing.');
    const id = ++this.nextId;
    this.pending.set(id, callback);
    try { this.worker.postMessage({ id, room, revision, metrics, eventDay }); }
    catch (error) { this.pending.delete(id); throw error; }
  }
  close() {
    if (this.closePromise) return this.closePromise;
    this.closing = true;
    if (this.exitCode !== undefined) return this.exitCode === 0 ? Promise.resolve() : Promise.reject(this.failure);
    this.worker.ref();
    this.closePromise = new Promise((resolve, reject) => {
      this.worker.once('exit', code => {
        if (code === 0) resolve();
        else reject(new Error(`Checkpoint worker exited with code ${code} during shutdown.`));
      });
      if (this.failure) this.worker.terminate().catch(reject);
      else this.worker.postMessage({ type: 'close' });
    });
    return this.closePromise;
  }
}
