import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Original app icon (restored 2026-12-16). Stored as base64 text so it can be
// committed through text-only tooling; decoded to assets/icon.png at build time.
const b64 = readFileSync(join(root, 'assets', 'icon-original.png.b64'), 'utf8').replace(/\s+/g, '');
const png = Buffer.from(b64, 'base64');
writeFileSync(join(root, 'assets', 'icon.png'), png);
console.log(`icon.png written from original icon (${png.length} bytes)`);
