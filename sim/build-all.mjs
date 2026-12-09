// Rebuild the 2nd grade page and every other grade section.
//   node sim/build-all.mjs
// The Rust build (sim-rs) is used when it has been built; it is about 6x faster.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const root = path.dirname(new URL(import.meta.url).pathname);
const project = path.join(root, '..');
const dataDir = path.join(project, 'data');
const rustBin = path.join(project, 'sim-rs', 'target', 'release', 'swiss-sim');
const useRust = !process.env.SIM_JS && fs.existsSync(rustBin);
const label = (slug) => (slug === 'kindergarten' ? 'Kindergarten'
  : slug.replace('-', ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()));

function simulate(flags) {
  if (useRust) execFileSync(rustBin, flags, { stdio: 'inherit', cwd: project });
  else execFileSync(process.execPath, [path.join(root, 'simulate.mjs'), ...flags], { stdio: 'inherit' });
}

console.log(useRust ? 'engine: Rust (sim-rs)' : 'engine: Node (sim/simulate.mjs)');

console.log('2nd grade, 5,000 runs…');
simulate(['--sims', '5000', '--live', '1']);

for (const slug of fs.readdirSync(path.join(dataDir, 'sections')).sort()) {
  const dir = path.join(dataDir, 'sections', slug);
  if (!fs.existsSync(path.join(dir, 'players.txt'))) continue;
  console.log(`\n${label(slug)}…`);
  simulate([
    '--section', label(slug), '--input', dir, '--out', path.join(dir, 'data.json'),
    '--sims', '1000', '--live', '0',
  ]);
}
console.log('\nall sections built');
