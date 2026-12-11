// Copy the page and the data into the deploy bundle.
//   node sim/pack.mjs
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const out = path.join(root, 'freebuff-sites-build', 'assets');
fs.rmSync(out, { recursive: true, force: true });
const copy = (from, to = from) => {
  const dst = path.join(out, to);
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.copyFileSync(path.join(root, from), dst);
};

copy('index.html');
copy('app.js');
copy('live-sim.js');
copy('styles.css');
copy('data.json');
copy('data/players.txt');
copy('data/teams.csv');
copy('data/entry-2nd-grade.csv');
copy('data/last-year.csv');
copy('data/backtest-summary.json');
copy('sim/simulate.mjs');

// the official pairings and results, one file per grade
const pubDir = path.join(root, 'published');
if (fs.existsSync(pubDir)) {
  for (const f of fs.readdirSync(pubDir)) {
    if (f.endsWith('.json')) copy(path.join('published', f), path.join('published', f));
  }
}

const secDir = path.join(root, 'data', 'sections');
for (const slug of fs.readdirSync(secDir)) {
  const file = path.join(secDir, slug, 'data.json');
  if (!fs.existsSync(file)) continue;
  copy(path.join('data', 'sections', slug, 'data.json'), path.join('data', 'sections', slug, 'data.json'));
}

// The Worker sits at the bundle root. It serves the page and keeps the live
// results in the D1 binding DB.
fs.copyFileSync(path.join(root, 'worker.js'), path.join(root, 'freebuff-sites-build', 'worker.js'));

let bytes = 0;
const walk = (d) => {
  for (const e of fs.readdirSync(d, { withFileTypes: true })) {
    const p = path.join(d, e.name);
    if (e.isDirectory()) walk(p); else bytes += fs.statSync(p).size;
  }
};
walk(out);
console.log(`bundle: ${(bytes / 1024 / 1024).toFixed(2)} MB`);
