const STORAGE_KEY = 'red-dragon-private-analytics-v1';
export const OPT_OUT_KEY = 'red-dragon-private-analytics-opt-out-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SECRET = /^[0-9a-f]{64}$/;
const VERSION = /^[a-z0-9._-]{1,100}$/i;

class AnalyticsRequestError extends Error {
  constructor(status) {
    super(`Analytics request failed (HTTP ${status}).`);
    this.status = status;
  }
}

function validCredential(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    UUID.test(value.subject_id) && SECRET.test(value.secret) && SECRET.test(value.game_secret) && SECRET.test(value.proof) &&
    Number.isSafeInteger(value.issued_at_ms) && value.issued_at_ms >= 0 &&
    typeof value.policy_version === 'string' && VERSION.test(value.policy_version);
}

function validPreference(value) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    ['off', 'allow', 'default'].includes(value.choice) &&
    (value.policyVersion === null || typeof value.policyVersion === 'string' && VERSION.test(value.policyVersion)) &&
    (value.credential === null || validCredential(value.credential)) &&
    typeof value.registered === 'boolean' &&
    (value.registrationEvent === null || typeof value.registrationEvent === 'string' && UUID.test(value.registrationEvent)) &&
    (!value.registered || Boolean(value.credential)) &&
    (!value.credential || Boolean(value.registrationEvent));
}

export class PrivateAnalytics {
  constructor({ url, storage, locks, fetcher, randomUUID, onChange, afterNotice = async () => {} }) {
    this.storage = storage;
    this.locks = locks;
    this.fetcher = fetcher;
    this.randomUUID = randomUUID;
    this.onChange = onChange;
    this.afterNotice = afterNotice;
    this.generation = 0;
    this.pendingWithdrawal = false;
    this.state = { status: 'disabled', policy: null, error: null };
    if (!url) return;
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:' || parsed.origin !== url || parsed.username || parsed.password)
      throw new Error('Private analytics URL must be an HTTPS origin.');
    this.url = parsed.origin;
  }

  publish(status, error = null) {
    const gameReporting = status === 'active' && this.preference?.choice === 'allow' &&
      this.preference.registered && this.preference.policyVersion === this.policy?.version;
    this.state = { status, policy: this.policy || null, error, gameReporting };
    this.onChange(this.state);
  }

  read() {
    const saved = this.storage.getItem(STORAGE_KEY);
    if (saved === null) return { choice: null, policyVersion: null, credential: null, registered: false, registrationEvent: null };
    const value = JSON.parse(saved);
    if (!validPreference(value)) throw new Error('The saved analytics preference is invalid.');
    return value;
  }

  save() {
    this.storage.setItem(STORAGE_KEY, JSON.stringify(this.preference));
  }

  gameSubject() {
    if (this.state.status !== 'active' || this.pendingWithdrawal || this.storage.getItem(OPT_OUT_KEY) !== null)
      return null;
    const preference = this.read();
    if (preference.choice !== 'allow' || !preference.registered ||
        preference.policyVersion !== this.policy?.version) return null;
    return { subject_id: preference.credential.subject_id, game_secret: preference.credential.game_secret };
  }

  async request(path, body) {
    const response = await this.fetcher(`${this.url}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new AnalyticsRequestError(response.status);
    return response;
  }

  async loadPolicy() {
    const policy = await (await this.request('/policy')).json();
    if (typeof policy.requires_opt_in !== 'boolean' || typeof policy.policy_version !== 'string' ||
        !VERSION.test(policy.policy_version) || typeof policy.notice_url !== 'string')
      throw new Error('The analytics policy response is invalid.');
    const notice = new URL(policy.notice_url);
    if (notice.protocol !== 'https:' || notice.username || notice.password) throw new Error('The analytics notice URL is invalid.');
    this.policy = { requiresOptIn: policy.requires_opt_in, version: policy.policy_version, noticeUrl: notice.href };
  }

  async start() {
    if (!this.url) { this.publish('disabled'); return; }
    if (this.pendingWithdrawal) { await this.chooseOff(); return; }
    const generation = ++this.generation;
    try {
      this.preference = this.read();
      if (this.preference.choice === 'off' || this.storage.getItem(OPT_OUT_KEY) !== null) {
        this.publish('off');
        if (this.preference.credential) await this.chooseOff();
        return;
      }
      if (typeof this.locks?.request !== 'function') throw new Error('This browser cannot safely synchronize analytics preferences.');
      this.publish('loading');
      await this.loadPolicy();
      if (generation !== this.generation) return;
      const allowed = this.preference.choice === 'allow' && this.preference.policyVersion === this.policy.version;
      if (this.policy.requiresOptIn && !allowed) { this.publish('choice'); return; }
      if (!allowed) {
        this.publish('notice');
        await this.afterNotice();
        if (generation !== this.generation) return;
      }
      await this.activate(allowed ? 'allow' : 'default', generation, false);
    } catch (error) {
      if (generation === this.generation) this.publish('error', error.message);
    }
  }

  async chooseAllow() {
    if (!this.url) return;
    const generation = ++this.generation;
    try {
      if (this.pendingWithdrawal) throw new Error('Retry deletion of previously linked data before enabling analytics.');
      this.preference = this.read();
      if (this.preference.choice === 'off' && this.preference.credential)
        throw new Error('Delete previously linked data before enabling analytics.');
      if (!this.policy) throw new Error('Open the current analytics notice before enabling collection.');
      const observedOptOut = this.storage.getItem(OPT_OUT_KEY);
      if (generation !== this.generation) return;
      await this.activate('allow', generation, true, observedOptOut);
    } catch (error) {
      if (generation === this.generation) this.publish('error', error.message);
    }
  }

  async openChoices() {
    if (!this.url) return;
    const generation = ++this.generation;
    try {
      this.preference = this.read();
      if (this.preference.choice === 'off' && this.preference.credential)
        throw new Error('Retry deletion of previously linked data before enabling analytics.');
      await this.loadPolicy();
      if (generation === this.generation) this.publish('choice');
    } catch (error) {
      if (generation === this.generation) this.publish('error', error.message);
    }
  }

  async activate(choice, generation, explicit, observedOptOut = null) {
    if (typeof this.locks?.request !== 'function') throw new Error('This browser cannot safely synchronize analytics preferences.');
    await this.locks.request(STORAGE_KEY, async () => {
      if (generation !== this.generation) return;
      this.preference = this.read();
      const currentOptOut = this.storage.getItem(OPT_OUT_KEY);
      if (currentOptOut !== null) {
        if (!explicit || observedOptOut !== currentOptOut) { this.publish('off'); return; }
        if (this.preference.credential) throw new Error('Delete previously linked data before enabling analytics.');
        this.storage.removeItem(OPT_OUT_KEY);
      }
      if (!explicit && this.preference.choice === 'off') { this.publish('off'); return; }
      if (!explicit && this.preference.choice === 'allow' && this.preference.policyVersion === this.policy.version)
        choice = 'allow';
      this.preference.choice = choice;
      this.preference.policyVersion = this.policy.version;
      if (this.preference.credential && !this.preference.registered &&
          this.preference.credential.policy_version !== this.policy.version) {
        await this.removeLinkedData(generation);
        if (generation !== this.generation) return;
        this.preference.choice = choice;
        this.preference.policyVersion = this.policy.version;
      }
      this.save();
      if (!this.preference.credential) {
        const credential = await (await this.request('/prepare', {})).json();
        if (generation !== this.generation) return;
        if (this.storage.getItem(OPT_OUT_KEY) !== null) { this.publish('off'); return; }
        if (!validCredential(credential) || credential.policy_version !== this.policy.version)
          throw new Error('The analytics registration response is invalid.');
        this.preference.credential = credential;
        this.preference.registrationEvent = this.randomUUID();
        this.preference.registered = false;
        this.save();
      }
      const credential = this.preference.credential;
      this.visitEvent ||= this.randomUUID();
      const body = this.preference.registered
        ? { subject_id: credential.subject_id, secret: credential.secret, decision: choice,
          event_id: this.visitEvent, policy_version: this.policy.version }
        : { ...credential, decision: choice, event_id: this.preference.registrationEvent };
      if (this.storage.getItem(OPT_OUT_KEY) !== null) { this.publish('off'); return; }
      if (this.preference.registered) await this.request('/visit', body);
      else {
        try { await this.request('/register', body); }
        catch (error) {
          if (!(error instanceof AnalyticsRequestError) || error.status !== 403) throw error;
          if (generation !== this.generation) return;
          if (this.storage.getItem(OPT_OUT_KEY) !== null) { this.publish('off'); return; }
          try {
            await this.request('/visit', {
              subject_id: credential.subject_id, secret: credential.secret, decision: choice,
              event_id: this.preference.registrationEvent, policy_version: this.policy.version,
            });
          } catch (recoveryError) {
            if (recoveryError instanceof AnalyticsRequestError && recoveryError.status === 403)
              throw new Error('Registration could not be recovered. Stop analytics and delete linked data before trying again.');
            throw recoveryError;
          }
        }
      }
      if (generation !== this.generation) return;
      this.preference.registered = true;
      this.save();
      this.visitEvent = null;
      this.publish('active');
    });
  }

  observeOptOut() {
    if (this.pendingWithdrawal) return;
    ++this.generation;
    this.publish('off');
  }

  async chooseOff() {
    if (!this.url) return;
    const generation = ++this.generation;
    this.pendingWithdrawal = true;
    try {
      this.storage.setItem(OPT_OUT_KEY, this.randomUUID());
      this.publish('stopping');
      if (typeof this.locks?.request !== 'function') throw new Error('This browser cannot safely synchronize analytics preferences.');
      await this.locks.request(STORAGE_KEY, async () => {
        this.preference = this.read();
        this.preference.choice = 'off';
        this.save();
        if (this.preference.credential) await this.removeLinkedData(generation);
        else if (generation === this.generation) this.publish('off');
      });
      if (generation === this.generation) this.pendingWithdrawal = false;
    } catch (error) {
      if (generation === this.generation) this.publish('error', `Could not confirm analytics stopped or linked data was deleted: ${error.message}`);
    }
  }

  async removeLinkedData(generation) {
    await this.request('/withdraw', this.preference.credential);
    if (generation !== this.generation) return;
    this.preference.credential = null;
    this.preference.registered = false;
    this.preference.registrationEvent = null;
    this.save();
    this.publish('off');
  }
}
