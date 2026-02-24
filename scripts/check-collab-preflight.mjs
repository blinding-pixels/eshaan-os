/* global fetch */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

const root = process.cwd();
const baseUrl = (process.env.HUB_BASE_URL || 'https://eshaansood.org').replace(/\/$/, '');
const expectedWsUrl = (process.env.HUB_COLLAB_WS_URL_EXPECTED || 'wss://collab.eshaansood.org').replace(/\/$/, '');
const sidecarSecret = process.env.HUB_COLLAB_TOKEN_SECRET_SIDECAR || '';
const socketSecret = process.env.HUB_COLLAB_TOKEN_SECRET_SOCKET || '';

const fail = (message) => {
  console.error(message);
  process.exit(1);
};

const assert = (condition, message) => {
  if (!condition) {
    fail(message);
  }
};

const readEnvValueFromFile = async (filename, key) => {
  try {
    const content = await readFile(path.join(root, filename), 'utf8');
    const lines = content.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) {
        continue;
      }
      const separatorIndex = trimmed.indexOf('=');
      if (separatorIndex <= 0) {
        continue;
      }
      const name = trimmed.slice(0, separatorIndex).trim();
      const value = trimmed.slice(separatorIndex + 1).trim();
      if (name === key) {
        return value;
      }
    }
  } catch {
    return null;
  }

  return null;
};

const request = async (target) => {
  const response = await fetch(target);
  const payload = await response.json().catch(() => ({}));
  return { status: response.status, payload };
};

if ((sidecarSecret && !socketSecret) || (!sidecarSecret && socketSecret)) {
  fail('BLOCKING INPUTS REQUIRED: provide both HUB_COLLAB_TOKEN_SECRET_SIDECAR and HUB_COLLAB_TOKEN_SECRET_SOCKET to verify secret parity.');
}

if (!sidecarSecret || !socketSecret) {
  console.log('Secret parity check skipped: set HUB_COLLAB_TOKEN_SECRET_SIDECAR and HUB_COLLAB_TOKEN_SECRET_SOCKET to validate exact match.');
} else {
  assert(
    sidecarSecret === socketSecret,
    'Secret parity failed: HUB_COLLAB_TOKEN_SECRET differs between sidecar and collab service.',
  );
  console.log('Secret parity check passed.');
}

const health = await request(`${baseUrl}/api/hub/health`);
assert(health.status === 200, `Hub health check failed (${health.status}).`);

const mintedWsUrl = String(health.payload?.collaborationWebsocketUrl || '').replace(/\/$/, '');
assert(mintedWsUrl === expectedWsUrl, `Hub WS URL mismatch: expected=${expectedWsUrl} actual=${mintedWsUrl || 'missing'}`);
console.log('Hub-side WS URL parity check passed.');

const envProductionWsUrl = (await readEnvValueFromFile('.env.production', 'VITE_HUB_COLLAB_WS_URL')) || '';
if (!envProductionWsUrl) {
  console.log('Frontend URL check skipped: .env.production missing VITE_HUB_COLLAB_WS_URL.');
} else {
  const normalized = envProductionWsUrl.replace(/\/$/, '');
  assert(
    normalized === expectedWsUrl,
    `Frontend WS URL mismatch in .env.production: expected=${expectedWsUrl} actual=${normalized}`,
  );
  console.log('Frontend .env.production WS URL parity check passed.');
}

console.log('Collab preflight checks passed.');
