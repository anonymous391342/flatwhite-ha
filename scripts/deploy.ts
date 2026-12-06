#!/usr/bin/env bun
/**
 * Build Flatwhite, copy it into Home Assistant, and point the dashboard resource at the new file.
 *
 * Usage: bun run deploy
 *
 * Settings come from .deploy.env in the project root (see .deploy.env.example):
 *   HA_URL        e.g. http://homeassistant.local:8123
 *   HA_TOKEN      a long-lived access token from your HA profile
 *   DEST          a mounted folder (Samba add-on), e.g. /Volumes/config/www/community,
 *                 or an SSH target (SSH add-on), e.g. root@homeassistant.local:/config/www/community
 *   RESOURCE_URL  optional, defaults to /local/community/flatwhite-home.js
 *
 * The resource URL gets ?v=<hash of the built file>, so every build is a new URL and
 * browsers fetch it without any manual version bump.
 */
import { createHash } from 'node:crypto';
import { copyFile, readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const BUNDLE = 'flatwhite-home.js';
const bundlePath = join(root, 'dist', BUNDLE);

function fail(message: string): never {
  console.error(`\n✗ ${message}`);
  process.exit(1);
}

async function loadEnv(): Promise<Record<string, string>> {
  let text: string;
  try {
    text = await readFile(join(root, '.deploy.env'), 'utf8');
  } catch {
    fail('No .deploy.env found. Copy .deploy.env.example to .deploy.env and fill it in.');
  }
  const env: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = line.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/);
    if (m) env[m[1]] = m[2];
  }
  return env;
}

async function run(cmd: string[]) {
  const proc = Bun.spawn(cmd, { cwd: root, stdout: 'inherit', stderr: 'inherit' });
  const code = await proc.exited;
  if (code !== 0) fail(`${cmd.join(' ')} failed (exit ${code}). Nothing was copied.`);
}

async function copyBundle(dest: string): Promise<string> {
  if (dest.includes(':')) {
    // SSH target: scp keeps the same file name on the other end.
    const target = `${dest.replace(/\/+$/, '')}/${BUNDLE}`;
    await run(['scp', bundlePath, target]);
    return target;
  }
  // Mounted Samba share.
  const target = join(dest, BUNDLE);
  await copyFile(bundlePath, target);
  return target;
}

/** Sets the dashboard resource URL over Home Assistant's websocket API. */
function updateResource(haUrl: string, token: string, resourceUrl: string, newUrl: string): Promise<void> {
  const ws = new WebSocket(haUrl.replace(/^http/, 'ws').replace(/\/$/, '') + '/api/websocket');
  const send = (msg: object) => ws.send(JSON.stringify(msg));

  return new Promise<void>((resolve, reject) => {
    const finish = (err?: Error) => {
      clearTimeout(timer);
      ws.close();
      err ? reject(err) : resolve();
    };
    const timer = setTimeout(() => finish(new Error('Timed out talking to Home Assistant.')), 15000);
    let updateId = 0;

    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.type === 'auth_required') return send({ type: 'auth', access_token: token });
      if (msg.type === 'auth_invalid') return finish(new Error('HA_TOKEN was rejected. Create a new long-lived token.'));
      if (msg.type === 'auth_ok') return send({ id: 1, type: 'lovelace/resources' });

      if (msg.id === 1) {
        if (!msg.success) return finish(new Error(msg.error?.message ?? 'Could not list dashboard resources.'));
        // Match without the ?v= part, so the resource is found whatever version it has now.
        const match = (msg.result as { id: string; url: string }[]).find((r) => r.url.split('?')[0] === resourceUrl);
        if (!match) return finish(new Error(`No dashboard resource at ${resourceUrl}. Add it in Settings → Dashboards → Resources first.`));
        updateId = 2;
        return send({ id: updateId, type: 'lovelace/resources/update', resource_id: match.id, res_type: 'module', url: newUrl });
      }
      if (msg.id === updateId) {
        return msg.success ? finish() : finish(new Error(msg.error?.message ?? 'Resource update failed.'));
      }
    };
    ws.onerror = () => finish(new Error('Could not connect to Home Assistant. Check HA_URL.'));
  });
}

const env = await loadEnv();
for (const key of ['HA_URL', 'HA_TOKEN', 'DEST']) if (!env[key]) fail(`${key} is missing from .deploy.env.`);
const resourceUrl = env.RESOURCE_URL || '/local/community/flatwhite-home.js';

console.log('→ Checking types');
await run(['bun', 'run', 'check']);
console.log('→ Building');
await run(['bun', 'run', 'build']);

const hash = createHash('sha256').update(await readFile(bundlePath)).digest('hex').slice(0, 10);

console.log(`→ Copying to ${env.DEST}`);
const copied = await copyBundle(env.DEST);
console.log(`  wrote ${copied}`);

const newUrl = `${resourceUrl}?v=${hash}`;
console.log(`→ Pointing Home Assistant at ${newUrl}`);
await updateResource(env.HA_URL, env.HA_TOKEN, resourceUrl, newUrl).catch((e) => fail(e.message));

console.log('\n✓ Deployed. Hard-refresh the dashboard (or reopen the app) to load it.');
