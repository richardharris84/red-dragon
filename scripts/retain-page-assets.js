import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const retentionMs = 31 * 24 * 60 * 60 * 1000;
const assetName = /^[\w.-]+-[\w-]{8}\.[a-z0-9]+$/i;
const digest = data => createHash('sha256').update(data).digest('hex');
const assetReferences = html => [...html.matchAll(/(?:src|href)=["']\/assets\/([^"'?#]+)["']/g)]
  .map(match => match[1]).sort().join('\n');

async function fetchBytes(fetcher, url) {
  const response = await fetcher(url);
  if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

export async function retainPageAssets({ dist, origin, runId, expectedRunId, fetcher = fetch, now = Date.now(), bootstrap }) {
  if (!/^\d+$/.test(runId) || !/^\d+$/.test(expectedRunId)) throw new Error('Deployment run IDs are required.');
  const assetsDir = join(dist, 'assets');
  const currentNames = await readdir(assetsDir);
  if (!currentNames.length || currentNames.some(name => !assetName.test(name))) {
    throw new Error('Current build assets must all have hashed filenames.');
  }
  const current = new Map(await Promise.all(currentNames.map(async name => [name, await readFile(join(assetsDir, name))])));
  const manifestResponse = await fetcher(`${origin}/asset-retention.json?deployment=${now}`);
  let previous;

  if (manifestResponse.status === 404 && bootstrap) {
    if (expectedRunId !== '51881674343') throw new Error('Bootstrap artifact is not the latest successful deployment.');
    const oldHtml = await readFile(join(bootstrap, 'index.html'), 'utf8');
    const liveHtml = (await fetchBytes(fetcher, `${origin}/?deployment=${now}`)).toString();
    if (!assetReferences(oldHtml) || assetReferences(oldHtml) !== assetReferences(liveHtml)) {
      throw new Error('Bootstrap artifact does not match the currently deployed HTML.');
    }
    const names = await readdir(join(bootstrap, 'assets'));
    previous = Object.fromEntries(await Promise.all(names.map(async name => {
      if (!assetName.test(name)) throw new Error(`Invalid bootstrap asset: ${name}`);
      return [name, { sha256: digest(await readFile(join(bootstrap, 'assets', name))), active: true }];
    })));
  } else {
    if (!manifestResponse.ok) throw new Error(`Failed to fetch asset retention manifest: ${manifestResponse.status}`);
    const manifest = await manifestResponse.json();
    if (manifest.version !== 1 || manifest.runId !== expectedRunId || !manifest.assets || Array.isArray(manifest.assets) ||
        typeof manifest.assets !== 'object' || !Object.values(manifest.assets).some(info => info?.active === true)) {
      throw new Error('Invalid asset retention manifest.');
    }
    previous = manifest.assets;
  }

  const next = {};
  for (const [name, info] of Object.entries(previous)) {
    if (!assetName.test(name) || !info || !/^[a-f0-9]{64}$/.test(info.sha256) ||
        typeof info.active !== 'boolean' || (!info.active && !Number.isSafeInteger(info.retainUntil))) {
      throw new Error(`Invalid retained asset entry: ${name}`);
    }
    const retainUntil = info.active ? now + retentionMs : info.retainUntil;
    if (!current.has(name) && retainUntil <= now) continue;
    const data = await fetchBytes(fetcher, `${origin}/assets/${encodeURIComponent(name)}?deployment=${now}`);
    if (digest(data) !== info.sha256) throw new Error(`Previously deployed asset changed: ${name}`);
    if (current.has(name) && digest(current.get(name)) !== info.sha256) throw new Error(`Asset hash collision: ${name}`);
    if (!current.has(name)) {
      await writeFile(join(assetsDir, name), data);
      next[name] = { sha256: info.sha256, active: false, retainUntil };
    }
  }
  for (const [name, data] of current) next[name] = { sha256: digest(data), active: true };
  await writeFile(join(dist, 'asset-retention.json'), JSON.stringify({ version: 1, runId, assets: next }));
}

function latestDeploymentRun() {
  const api = path => JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8' }));
  const deployments = api('repos/richardharris84/red-dragon/deployments?environment=github-pages&per_page=100');
  for (const deployment of deployments) {
    const statuses = api(`repos/richardharris84/red-dragon/deployments/${deployment.id}/statuses`);
    if (statuses[0]?.state === 'success') {
      const runId = statuses[0].log_url?.match(/\/actions\/runs\/(\d+)\//)?.[1];
      if (!runId) throw new Error('Latest Pages deployment does not identify its workflow run.');
      return runId;
    }
  }
  throw new Error('No successful Pages deployment found.');
}

async function main() {
  const origin = 'https://dragonisles.app';
  const runId = process.env.GITHUB_RUN_ID;
  if (process.argv[2] === '--verify') {
    const expected = await readFile(join('dist', 'asset-retention.json'));
    for (let attempt = 0; attempt < 10; attempt++) {
      const response = await fetch(`${origin}/asset-retention.json?deployment=${Date.now()}`);
      if (response.ok && Buffer.from(await response.arrayBuffer()).equals(expected)) return;
      await new Promise(resolve => setTimeout(resolve, 3000));
    }
    throw new Error('Deployed asset retention manifest did not become visible.');
  }
  const expectedRunId = latestDeploymentRun();
  const response = await fetch(`${origin}/asset-retention.json?deployment=${Date.now()}`);
  let bootstrap;
  let temporary;
  try {
    if (response.status === 404) {
      temporary = await mkdtemp(join(tmpdir(), 'pages-bootstrap-'));
      execFileSync('gh', ['run', 'download', '51881674343', '--repo', 'richardharris84/red-dragon', '--name', 'github-pages', '--dir', temporary], { stdio: 'inherit' });
      bootstrap = join(temporary, 'site');
      await mkdir(bootstrap);
      execFileSync('tar', ['-xf', join(temporary, 'artifact.tar'), '-C', bootstrap], { stdio: 'inherit' });
    } else if (!response.ok) {
      throw new Error(`Failed to check asset retention manifest: ${response.status}`);
    }
    await retainPageAssets({ dist: 'dist', origin, runId, expectedRunId, bootstrap });
  } finally {
    if (temporary) await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
