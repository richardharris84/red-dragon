let loading;

function loadTurnstile() {
  if (loading) return loading;
  const script = document.createElement('script');
  script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  script.async = true;
  loading = new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('The bot check could not load. Check your connection and try again.')), 12000);
    script.onload = () => {
      clearTimeout(timer);
      if (typeof window.turnstile?.render !== 'function') reject(new Error('The bot check did not initialize. Please try again.'));
      else resolve(window.turnstile);
    };
    script.onerror = () => { clearTimeout(timer); reject(new Error('The bot check could not load. Allow Cloudflare challenges and try again.')); };
    document.head.append(script);
  }).catch(error => {
    script.remove(); loading = null;
    throw error;
  });
  return loading;
}

export async function getTurnstileToken(sitekey, action, container, signal, onInteractive) {
  if (!sitekey) throw new Error('Bot verification is not configured for this website. Contact the operator.');
  if (signal.aborted) throw new Error('Bot verification cancelled.');
  let widget, timer, cancel, turnstile;
  const cancelled = new Promise((_, reject) => {
    cancel = () => reject(new Error('Bot verification cancelled.'));
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    turnstile = await Promise.race([loadTurnstile(), cancelled]);
    return await Promise.race([new Promise((resolve, reject) => {
      const timeout = () => reject(new Error('The bot check did not respond. Check your connection, allow Cloudflare challenges, and try again.'));
      timer = setTimeout(timeout, 30000);
      let failures = 0, interactive = false;
      widget = turnstile.render(container, {
        sitekey, action, execution: 'execute', appearance: 'always', size: 'compact',
        retry: 'auto', 'retry-interval': 2000,
        callback: token => {
          if (typeof token !== 'string' || !token || token.length > 2048) reject(new Error('The bot check returned an invalid token.'));
          else resolve(token);
        },
        'error-callback': code => {
          // Removing the widget cancels Turnstile's own retry, so let transient failures run first.
          if (/^(110600|200500|300|600)/.test(code) && ++failures < 3) return true;
          reject(new Error(`The bot check failed (Cloudflare code ${code || 'unknown'}). Turn off ad blockers or VPN, or try another browser.`));
          return true;
        },
        'before-interactive-callback': () => {
          if (!interactive) {
            interactive = true;
            clearTimeout(timer);
            timer = setTimeout(timeout, 120000);
          }
          onInteractive?.();
        },
        'expired-callback': () => reject(new Error('The bot check expired. Please try again.')),
        'timeout-callback': () => reject(new Error('The bot check timed out. Please try again.')),
      });
      turnstile.execute(widget);
    }), cancelled]);
  } finally {
    clearTimeout(timer);
    if (cancel) signal.removeEventListener('abort', cancel);
    if (widget !== undefined) turnstile.remove(widget);
  }
}
