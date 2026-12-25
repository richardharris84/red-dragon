import { readFileSync, existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const read = path => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('search and sharing metadata', () => {
  it('keeps canonical, sitemap, structured data and sharing image consistent', () => {
    const html = read('../client/index.html');
    const canonical = html.match(/<link rel="canonical" href="([^"]+)">/)[1];
    const image = html.match(/<meta property="og:image" content="([^"]+)">/)[1];
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const sitemap = read('../client/public/sitemap.xml');
    const robots = read('../client/public/robots.txt');
    expect(sitemap).toContain(`<loc>${canonical}</loc>`);
    expect(robots).toContain(`Sitemap: ${new URL('sitemap.xml', canonical)}`);
    expect(data['@graph'].map(item => item['@type'])).toEqual(['WebSite', 'VideoGame']);
    expect(data['@graph'].every(item => item.url === canonical)).toBe(true);
    expect(html).toContain(`<meta property="og:url" content="${canonical}">`);
    expect(html).toContain(`<meta name="twitter:image" content="${image}">`);
    expect(new URL(image).origin).toBe(new URL(canonical).origin);
    expect(existsSync(new URL(`../client/public${new URL(image).pathname}`, import.meta.url))).toBe(true);
    expect(html).not.toMatch(/<meta name="robots" content="[^"]*noindex/i);
  });
});
