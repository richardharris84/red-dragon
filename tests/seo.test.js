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
    expect(html).toContain('<title>Red Dragon Isles | Free Online Real-Time Strategy Game</title>');
    expect(html).toContain('Play Red Dragon Isles, a free online RTS.');
    expect(html).toContain('free browser real-time strategy game');
    expect(data['@graph'].find(item => item['@type'] === 'VideoGame').description).toContain('real-time strategy game');
    expect(html).toContain(`<meta property="og:url" content="${canonical}">`);
    expect(html).toContain(`<meta name="twitter:image" content="${image}">`);
    expect(new URL(image).origin).toBe(new URL(canonical).origin);
    expect(existsSync(new URL(`../client/public${new URL(image).pathname}`, import.meta.url))).toBe(true);
    expect(html).not.toMatch(/<meta name="robots" content="[^"]*noindex/i);
  });

  it('exposes a distinct, linked story page in the sitemap', () => {
    const home = read('../client/index.html');
    const story = read('../client/story/index.html');
    const sitemap = read('../client/public/sitemap.xml');
    const homeUrl = home.match(/<link rel="canonical" href="([^"]+)">/)[1];
    const storyUrl = story.match(/<link rel="canonical" href="([^"]+)">/)[1];
    const storyLink = home.match(/<a href="([^"]+)">Read the Red Dragon Isles short story<\/a>/)[1];
    const playLink = story.match(/<a class="play-button" href="([^"]+)">/)[1];

    expect(new URL(storyLink, homeUrl).href).toBe(storyUrl);
    expect(new URL(playLink, storyUrl).href).toBe(homeUrl);
    expect(sitemap.match(/<loc>[^<]+<\/loc>/g)).toEqual([
      `<loc>${homeUrl}</loc>`,
      `<loc>${storyUrl}</loc>`,
    ]);
    expect(storyUrl).not.toBe(homeUrl);
    expect(story).toContain(`<meta property="og:url" content="${storyUrl}">`);
    expect(story).toMatch(/<title>[^<]+<\/title>/);
    expect(story).toMatch(/<meta name="description" content="[^"]+">/);
    expect(story).not.toMatch(/<meta name="robots" content="[^"]*noindex/i);
    expect(story).toMatch(/<article>[\s\S]*<h1>Under the Red Wings<\/h1>[\s\S]*<\/article>/);
    expect(story).not.toMatch(/<script\b/i);
    expect(home.match(/<h1(?:\s|>)/g)).toHaveLength(1);
    expect(story.match(/<h1(?:\s|>)/g)).toHaveLength(1);
    expect(home).toContain('<h2 id="outcome-title"></h2>');
  });
});
