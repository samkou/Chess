// Check the model's noise against a real past event.
//
// Input: a CSV from the official standings of a past K-12 grade section with
// these columns: name, section, rating, points, place (see data/last-year.csv).
// The file needs one section only, or you give the section with --section.
//
//   node sim/backtest.mjs                                  # 2nd grade rows of data/last-year.csv
//   node sim/backtest.mjs data/last-year.csv --section "1st Grade"
//
// The event is over, so the model cannot be run on that field without all of
// its players. What can be compared is the spread of the scores: for each
// rating band, the real points and the model's points at the same rating.
// That is the check of the form settings (FORM_SD_*, GAME_SD).
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);
const dataDir = path.join(root, '..', 'data');
const args = process.argv.slice(2);
const argVal = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const file = args.find((a) => a.endsWith('.csv')) || path.join(dataDir, 'last-year.csv');
const section = argVal('section', '2nd Grade');

const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
const head = lines[0].split(',').map((s) => s.trim().toLowerCase());
const ci = {
  name: head.indexOf('name'),
  section: head.indexOf('section'),
  rating: head.indexOf('rating'),
  points: head.indexOf('points'),
};
const rows = lines.slice(1).map((l) => {
  const c = l.split(',').map((s) => s.trim());
  return {
    name: c[ci.name],
    section: ci.section >= 0 ? c[ci.section] : section,
    rating: /^\d+$/.test(c[ci.rating] || '') ? Number(c[ci.rating]) : null,
    points: Number(c[ci.points]),
  };
}).filter((r) => r.name && Number.isFinite(r.points) && r.section === section && r.rating != null);

const model = JSON.parse(fs.readFileSync(path.join(root, '..', 'data.json'), 'utf8'));

const BANDS = [
  [0, 400], [400, 700], [700, 1000], [1000, 1300], [1300, 1500], [1500, 9999],
];
const bandOf = (r) => BANDS.findIndex(([lo, hi]) => r >= lo && r < hi);
const bandName = (b) => (BANDS[b][1] > 9000 ? `${BANDS[b][0]}+` : `${BANDS[b][0]}-${BANDS[b][1] - 1}`);

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const sd = (a) => {
  if (a.length < 2) return NaN;
  const m = mean(a);
  return Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (a.length - 1));
};

const realBands = BANDS.map(() => []);
for (const r of rows) realBands[bandOf(r.rating)].push(r.points);

const modelBands = BANDS.map(() => []);
for (const p of model.players) {
  if (p.estimated) continue;
  // the spread of one player's points: the runs inside the player, plus the
  // spread of the players themselves around the band mean
  const b = bandOf(p.rating);
  modelBands[b].push(p);
}

console.log(`backtest: ${section}, ${rows.length} players read from the official standings`);
console.log('band          real n  real mean  real sd | model n  model mean  model sd  real/model sd');
let realSdAll = [], modelAvgAll = [], modelVarAll = [];
for (let b = 0; b < BANDS.length; b++) {
  const real = realBands[b];
  const mp = modelBands[b];
  if (!real.length && !mp.length) continue;
  if (real.length < 3) { continue; }
  const mAvg = mp.map((p) => p.avg);
  const within = mp.map((p) => (p.sd || 0) ** 2);
  const mm = mean(mAvg);
  const mVar = mean(within) + mAvg.reduce((x, y) => x + (y - mm) ** 2, 0) / mAvg.length;
  const rs = sd(real), ms = Math.sqrt(mVar);
  realSdAll.push(...real);
  modelAvgAll.push(...mAvg);
  // Law of Total Variance: keep both the spread inside a player's runs and the
  // spread of player means. Comparing real scores with means understates the
  // model even for an oracle.
  modelVarAll.push(...within);
  console.log(`${bandName(b).padEnd(12)}  ${String(real.length).padStart(6)}  ${mean(real).toFixed(2).padStart(9)}`
    + `  ${rs.toFixed(2).padStart(7)} | ${String(mp.length).padStart(7)}  ${mm.toFixed(2).padStart(10)}`
    + `  ${ms.toFixed(2).padStart(8)}  ${(rs / ms).toFixed(2).padStart(9)}`);
}
const rs = sd(realSdAll);
const mmAll = mean(modelAvgAll);
const mvAll = mean(modelVarAll) + mean(modelAvgAll.map((x) => (x - mmAll) ** 2));
const ms = Math.sqrt(mvAll);
const ratio = rs / ms;
console.log(`\nall bands: real sd ${rs.toFixed(2)} points, model sd ${ms.toFixed(2)} points, ratio ${ratio.toFixed(2)}`);
console.log(ratio > 1.15
  ? 'The real event spread out a little more than the model. Raise the form spread.'
  : ratio < 0.87
    ? 'The real event spread out a little less than the model. Lower the form spread.'
    : 'The model spread matches the real event. No change needed.');

const summary = {
  event: section,
  source: path.basename(file),
  players: rows.length,
  realSd: +rs.toFixed(2),
  modelSd: +ms.toFixed(2),
  ratio: +ratio.toFixed(2),
  bands: BANDS.map((_, b) => ({ band: bandName(b), n: realBands[b].length, realSd: +sd(realBands[b]).toFixed(2) }))
    .filter((x) => x.n >= 3),
};
fs.writeFileSync(path.join(dataDir, 'backtest-summary.json'), JSON.stringify(summary, null, 2));
console.log(`\nwritten: data/backtest-summary.json`);
