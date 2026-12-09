import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 250,000 runs for every section. The totals use all the runs; the run-by-run
// detail (score and round matrix) is kept for the first 5,000 runs only, so the
// data files stay small enough to publish. Re-running skips finished sections.
const root = path.dirname(new URL(import.meta.url).pathname);
const dataDir = path.join(root, '..', 'data');
const SIMS = 250000;
const DETAIL = 5000;
const label = (slug) => (slug === 'kindergarten' ? 'Kindergarten'
  : slug.replace('-', ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()));
const done = (file) => {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return d.meta && d.meta.sims === SIMS;
  } catch { return false; }
};

const jobs = [{ name: '2nd Grade', input: dataDir, out: path.join(dataDir, 'data.json') }];
for (const slug of fs.readdirSync(path.join(dataDir, 'sections')).sort()) {
  const dir = path.join(dataDir, 'sections', slug);
  if (!fs.existsSync(path.join(dir, 'players.txt'))) continue;
  jobs.push({ name: label(slug), input: dir, out: path.join(dir, 'data.json') });
}

for (const job of jobs) {
  if (done(job.out)) { console.log(`skip ${job.name}: already ${SIMS} runs`); continue; }
  console.log(`\n${job.name}, ${SIMS} runs (detail ${DETAIL})…  ${new Date().toISOString()}`);
  execFileSync(process.execPath, [path.join(root, 'simulate.mjs'),
    '--section', job.name, '--input', job.input, '--out', job.out,
    '--sims', String(SIMS), '--detail', String(DETAIL),
    '--live', job.name === '2nd Grade' ? '1' : '0'], { stdio: 'inherit' });
  console.log(`done ${job.name}  ${new Date().toISOString()}`);
}
console.log('\nall sections finished');
