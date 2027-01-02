import { askJosh, displayJoshReply } from './josh.js';
import joshPortraitUrl from './assets/josh-portrait.jpg?url';
import joshPortraitWebpUrl from './assets/josh-portrait.webp?url';

export function setupJoshPanel($, historyKey) {
  let joshRequest = null;
  const joshArt = $('josh-art');
  const reportJoshImageError = () => { $('josh-image-error').hidden = false; };
  joshArt.addEventListener('error', reportJoshImageError);
  $('ask-josh-button').addEventListener('click', () => {
    if (!joshArt.hasAttribute('src')) {
      $('josh-art-webp').srcset = joshPortraitWebpUrl;
      joshArt.src = joshPortraitUrl;
    }
    $('josh').showModal();
  });
  $('close-josh').addEventListener('click', () => $('josh').close());
  $('josh').addEventListener('close', () => joshRequest?.abort());
  $('josh-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (joshRequest) return;
    const request = new AbortController();
    joshRequest = request;
    $('josh-submit').disabled = true; $('josh-form').setAttribute('aria-busy', 'true');
    $('josh-error').textContent = '';
    $('josh-message').textContent = 'Josh is thinking... Replies time out after 10 seconds.';
    try {
      const seen = JSON.parse(sessionStorage.getItem(historyKey) || '[]');
      if (!Array.isArray(seen) || seen.some(id => !Number.isInteger(id) || id < 0)) throw new Error('Josh answer history is invalid.');
      const reply = await askJosh($('server-url').value.trim(), $('josh-question').value.trim(), request.signal, seen);
      if (!request.signal.aborted) {
        if (!seen.includes(reply.adviceId)) sessionStorage.setItem(historyKey, JSON.stringify([...seen, reply.adviceId]));
        $('josh-message').textContent = displayJoshReply(reply);
      }
    } catch (error) {
      $('josh-message').textContent = '';
      if (!request.signal.aborted) $('josh-error').textContent = error.name === 'TimeoutError' || error.name === 'AbortError' ?
        'Josh did not answer within 10 seconds. The server may be waking up; please try again.' : error instanceof TypeError ?
          'Could not reach Josh. Check Connection settings; the server may be waking up or need an update.' : `Josh could not answer: ${error.message}`;
    } finally {
      joshRequest = null; $('josh-submit').disabled = false; $('josh-form').removeAttribute('aria-busy');
    }
  });
}
