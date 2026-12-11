import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

// 250,000 runs for every section. The totals use all the runs. The opponent and
// score-by-score tables count the first 50,000 runs (--detailruns), and the
// stored per-run matrices use the first 5,000 (--detail) so the data files stay
// small enough to publish. Every count is divided by the number of runs it came
// from. Re-running skips finished sections unless FORCE=1 is set.
// The Rust build (sim-rs) is used when it has been built; it is about 6x faster.
const root = path.dirname(new URL(import.meta.url).pathname);
const project = path.join(root, '..');
const dataDir = path.join(project, 'data');
const SIMS = 250000;
const DETAIL = 5000;      // stored per-run matrices
const DETAIL_RUNS = 50000; // opponent and score-by-score tables
const rustBin = path.join(project, 'sim-rs', 'target', 'release', 'swiss-sim');
const useRust = !process.env.SIM_JS && fs.existsSync(rustBin);
const label = (slug) => (slug === 'kindergarten' ? 'Kindergarten'
  : slug.replace('-', ' ').replace(/\b[a-z]/g, (c) => c.toUpperCase()));
const done = (file) => {
  try {
    const d = JSON.parse(fs.readFileSync(file, 'utf8'));
    return d.meta && d.meta.sims === SIMS && d.meta.detailRuns === DETAIL_RUNS;
  } catch { return false; }
};
// the published round 1 boards, so the run starts from the real pairings
const pairFile = path.join(project, 'published', '2nd-grade-round1.txt');
const hasPairs = fs.existsSync(pairFile);

console.log(useRust ? 'engine: Rust (sim-rs)' : 'engine: Node (sim/simulate.mjs)');

// 2nd grade goes to the project root, which is the file the page loads
const jobs = [{ name: '2nd Grade', input: dataDir, out: path.join(project, 'data.json') }];
for (const slug of fs.readdirSync(path.join(dataDir, 'sections')).sort()) {
  const dir = path.join(dataDir, 'sections', slug);
  if (!fs.existsSync(path.join(dir, 'players.txt'))) continue;
  jobs.push({ name: label(slug), input: dir, out: path.join(dir, 'data.json') });
}

for (const job of jobs) {
  if (process.env.ONLY && !job.name.toLowerCase().includes(process.env.ONLY.toLowerCase())) continue;
  if (process.env.SKIP && job.name.toLowerCase().includes(process.env.SKIP.toLowerCase())) continue;
  if (!process.env.FORCE && done(job.out)) { console.log(`skip ${job.name}: already ${SIMS} runs`); continue; }
  console.log(`\n${job.name}, ${SIMS} runs (detail ${DETAIL_RUNS})…  ${new Date().toISOString()}`);
  const flags = [
    '--section', job.name, '--input', job.input, '--out', job.out,
    '--sims', String(SIMS), '--detail', String(DETAIL),
    '--detailruns', String(DETAIL_RUNS),
    '--live', job.name === '2nd Grade' ? '1' : '0',
  ];
  if (job.name === '2nd Grade' && hasPairs) flags.push('--pairings', pairFile);
  if (useRust) {
    execFileSync(rustBin, flags, { stdio: 'inherit', cwd: project });
  } else {
    execFileSync(process.execPath, [path.join(root, 'simulate.mjs'), ...flags], { stdio: 'inherit' });
  }
  console.log(`done ${job.name}  ${new Date().toISOString()}`);
}
console.log('\nall sections finished');
