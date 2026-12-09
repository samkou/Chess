// Rebuild the 2nd grade page and every other grade section.
//   node sim/build-all.mjs
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.dirname(new URL(import.meta.url).pathname);
const dataDir = path.join(root, '..', 'data');
const label = (slug) => (slug === 'kindergarten' ? 'Kindergarten'
  : slug.replace('-', ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()));

console.log('2nd grade, 5,000 runs…');
execFileSync(process.execPath, [path.join(root, 'simulate.mjs'), '--sims', '5000', '--live', '1'],
  { stdio: 'inherit' });

for (const slug of fs.readdirSync(path.join(dataDir, 'sections')).sort()) {
  const dir = path.join(dataDir, 'sections', slug);
  if (!fs.existsSync(path.join(dir, 'players.txt'))) continue;
  console.log(`\n${label(slug)}…`);
  execFileSync(process.execPath, [path.join(root, 'simulate.mjs'),
    '--section', label(slug), '--input', dir, '--out', path.join(dir, 'data.json'),
    '--sims', '1000', '--live', '0'], { stdio: 'inherit' });
}
console.log('\nall sections built');
