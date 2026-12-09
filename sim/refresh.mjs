// One command for the whole loop: fetch the live entry list, compare it with our
// roster, save the files, and rerun the model.
//   node sim/refresh.mjs            fetch, diff, write, rerun 2nd grade
//   node sim/refresh.mjs --all      also build data.json for every other section
//   node sim/refresh.mjs --file x   use a saved page instead of the live URL
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseEntryList, sectionSlug } from './parse.mjs';

const root = path.dirname(new URL(import.meta.url).pathname);
const dataDir = path.join(root, '..', 'data');
const ENTRY_URL = 'https://www.kingregistration.com/entrylist/26K12Grades';
const args = process.argv.slice(2);
const argVal = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const file = argVal('file', '');
const allSections = args.includes('--all');

// ------------------------------------------------------------------- fetch
let html;
if (file) {
  html = fs.readFileSync(file, 'utf8');
} else {
  const t0 = Date.now();
  const res = await fetch(ENTRY_URL, { headers: { 'user-agent': 'Mozilla/5.0 (swiss-model)' } });
  if (!res.ok) throw new Error(`entry list returned ${res.status}`);
  html = await res.text();
  fs.mkdirSync(path.join(dataDir, 'raw'), { recursive: true });
  fs.writeFileSync(path.join(dataDir, 'raw', 'entry-list.html'), html);
  console.log(`fetched ${(html.length / 1024).toFixed(0)} kB from ${ENTRY_URL} in ${Date.now() - t0} ms`);
}

const rows = parseEntryList(html);
const bySection = new Map();
for (const r of rows) {
  if (!bySection.has(r.section)) bySection.set(r.section, []);
  bySection.get(r.section).push(r);
}
console.log(`sections: ${[...bySection].map(([s, l]) => `${s} ${l.length}`).join(', ')}`);

// ----------------------------------------------------- write section folders
const csvCell = (v) => (/[",]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v);
for (const [section, list] of bySection) {
  const dir = section === '2nd Grade' ? dataDir : path.join(dataDir, 'sections', sectionSlug(section));
  fs.mkdirSync(dir, { recursive: true });
  const csv = ['Name,Rating,USCF ID,State,Section,Byes,School',
    ...list.map((r) => [r.name, r.rating, r.uscf, r.state, r.section, r.byes, r.school].map(csvCell).join(','))];
  fs.writeFileSync(path.join(dir, 'entrants.csv'), csv.join('\r\n') + '\r\n');
  if (section !== '2nd Grade') {
    // no organizer projected points for the other sections: use the 2nd grade fit
    const table = ['| Name | Rating | Byes | Proj Pts | USCF ID |', '| --- | --- | --- | --- | --- |',
      ...list.map((r) => {
        const proj = r.rating ? Math.max(0, Math.min(7, (r.rating + 467) / 367)) : 3.5;
        return `| ${r.name} | ${r.rating || ''} | ${r.byes || ''} | ${proj.toFixed(1)} | ${r.uscf} |`;
      })].join('\n') + '\n';
    fs.writeFileSync(path.join(dir, 'players.txt'), table);
    fs.writeFileSync(path.join(dir, 'teams.csv'),
      list.filter((r) => r.school && r.uscf).map((r) => `${r.uscf}, ${r.school}`).join('\n') + '\n');
  }
}

// --------------------------------------------- compare and save the 2nd grade
const saved = path.join(dataDir, 'raw', 'entry-list.html');
if (!file) execFileSync(process.execPath, [path.join(root, 'sync.mjs'), saved, '--write'], { stdio: 'inherit' });

// ------------------------------------------------------------- rerun models
console.log('\nrerunning the 2nd grade model at 5,000 runs…');
execFileSync(process.execPath, [path.join(root, 'simulate.mjs'), '--sims', '5000', '--live', '1'], { stdio: 'inherit' });

if (allSections) {
  for (const section of bySection.keys()) {
    if (section === '2nd Grade') continue;
    const dir = path.join(dataDir, 'sections', sectionSlug(section));
    console.log(`\nbuilding ${section}…`);
    execFileSync(process.execPath, [path.join(root, 'simulate.mjs'),
      '--section', section, '--input', dir, '--out', path.join(dir, 'data.json'),
      '--sims', '1000', '--live', '0'], { stdio: 'inherit' });
  }
}

console.log(`\ndone. data as of ${new Date().toISOString()}`);
