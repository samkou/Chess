// Compare the model's expected points with the organizer's projected points.
// The projection comes with the entry list and is an outside forecast, so this
// is a check of the model against another opinion on the same field.
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);
const data = JSON.parse(fs.readFileSync(path.join(root, '..', 'data.json'), 'utf8'));
const rows = data.players.filter((p) => !p.estimated && p.proj != null);
const n = rows.length;
const meanPred = rows.reduce((a, p) => a + p.avg, 0) / n;
const meanProj = rows.reduce((a, p) => a + p.proj, 0) / n;
const mae = rows.reduce((a, p) => a + Math.abs(p.avg - p.proj), 0) / n;
let cov = 0, vp = 0, vr = 0;
for (const p of rows) {
  cov += (p.avg - meanPred) * (p.proj - meanProj);
  vp += (p.avg - meanPred) ** 2;
  vr += (p.proj - meanProj) ** 2;
}
const corr = cov / Math.sqrt(vp * vr);
const worst = [...rows].sort((a, b) => Math.abs(b.avg - b.proj) - Math.abs(a.avg - a.proj)).slice(0, 5);
console.log(`players compared: ${n}`);
console.log(`mean points: model ${meanPred.toFixed(2)}, organizer ${meanProj.toFixed(2)}`);
console.log(`mean absolute difference: ${mae.toFixed(2)} points`);
console.log(`correlation: ${corr.toFixed(3)}`);
console.log('largest differences:');
for (const p of worst) console.log(`  ${p.name}: model ${p.avg.toFixed(2)}, organizer ${p.proj.toFixed(1)} (${p.rating})`);
