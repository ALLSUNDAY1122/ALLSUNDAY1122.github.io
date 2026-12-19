import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// Original app icon. Stored as base64 text so it can be committed through
// text-only tooling; decoded to the icon assets at build time.
const b64 = readFileSync(join(root, 'assets', 'icon-original.png.b64'), 'utf8').replace(/\s+/g, '');
const png = Buffer.from(b64, 'base64');
// Verify against the canonical icon-appstore.png git blob SHA (feature branch).
const blobSha = createHash('sha1')
  .update(Buffer.concat([Buffer.from(`blob ${png.length}\0`), png]))
  .digest('hex');
if (blobSha !== '73b2a65cfe60d356ef04559cbb7868632529cdf7') {
  throw new Error(`icon SHA mismatch: ${blobSha}`);
}
writeFileSync(join(root, 'assets', 'icon-appstore.png'), png);
writeFileSync(join(root, 'assets', 'icon.png'), png);
console.log(`icon assets written from original icon (${png.length} bytes)`);
