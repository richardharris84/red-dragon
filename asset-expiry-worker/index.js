const MAX_AGE = 30 * 24 * 60 * 60;
const ASSET_PATH = /^\/assets\/[^/]+-[\w-]{8}\.[a-z0-9]+$/i;

export function withAssetExpiry(request, response, now = Date.now()) {
  const url = new URL(request.url);
  if (url.hostname !== 'dragonisles.app' || url.search || !ASSET_PATH.test(url.pathname) ||
      !['GET', 'HEAD'].includes(request.method) ||
      ['authorization', 'cookie', 'proxy-authorization', 'range'].some(name => request.headers.has(name)) ||
      response.status !== 200 || response.headers.has('set-cookie')) return response;

  const cacheControl = response.headers.get('cache-control') || '';
  const directives = cacheControl.toLowerCase().split(',').map(value => value.trim());
  const maxAge = directives.filter(value => /^max-age(?:=|$)/.test(value));
  if (maxAge.length !== 1 || maxAge[0] !== `max-age=${MAX_AGE}` || !directives.includes('immutable') ||
      directives.some(value => /^(private|no-store|no-cache|s-maxage)(?:=|$)/.test(value))) return response;
  const vary = response.headers.get('vary');
  if (vary && vary.toLowerCase().split(',').some(value => value.trim() !== 'accept-encoding')) return response;

  const ageHeader = response.headers.get('age');
  const dateHeader = response.headers.get('date');
  if (ageHeader === null || !/^\d+$/.test(ageHeader) || dateHeader === null) return response;
  const age = Number(ageHeader);
  const date = Date.parse(dateHeader);
  if (!Number.isSafeInteger(age) || !Number.isFinite(date) || date > now) return response;
  const elapsed = Math.max(age * 1000, now - date);
  const headers = new Headers(response.headers);
  headers.set('expires', new Date(now + Math.max(0, MAX_AGE * 1000 - elapsed)).toUTCString());
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

export default {
  async fetch(request, _env, context) {
    context.passThroughOnException();
    return withAssetExpiry(request, await fetch(request));
  },
};
