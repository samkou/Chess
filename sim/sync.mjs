// Read the live entry list, compare it with our roster, and (with --write)
// update data/entry-2nd-grade.csv, data/teams.csv and data/players.txt.
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname);
const dataDir = path.join(root, '..', 'data');
const file = process.argv[2] && !process.argv[2].startsWith('--') ? process.argv[2] : '/tmp/entries.html';
const WRITE = process.argv.includes('--write');

const decode = (s) => s
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));

const html = fs.readFileSync(file, 'utf8');
const cells = [];
for (const chunk of html.split(/<tr\b/i).slice(1)) {
  const row = chunk.split(/<\/tr>/i)[0];
  const tds = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)]
    .map((m) => decode(m[1].replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim());
  if (tds.length >= 8 && tds.some((t) => /^2nd Grade$/i.test(t))) cells.push(tds);
}

const strip = (s) => s.replace(/^[A-Z]{2}[A-Z0-9]{2,4}\s+/, '').trim();
// repair UTF-8 bytes that were decoded as Latin-1 ("NicÃ©phore")
const fixName = (s) => {
  if (!/[ÃÂ]/.test(s)) return s;
  try {
    const bytes = Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 0xff));
    const fixed = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    return /[ÃÂ]/.test(fixed) ? s : fixed;
  } catch (e) { return s; }
};
const rows = cells.map((tds) => {
  const [last, ...rest] = tds[1].split(',');
  const name = fixName([rest.join(',').trim(), last.trim()].filter(Boolean).join(' '));
  const rating = /^\d+$/.test(tds[2]) ? Number(tds[2]) : '';
  const uscf = /^\d+$/.test(tds[3]) ? tds[3] : '';
  return {
    name,
    rating,
    uscf,
    state: tds[4] || '',
    byes: tds[8] || '',
    school: strip(tds[9] || ''),
  };
});

console.log(`rows with section "2nd Grade": ${rows.length}`);
console.log('sample:', JSON.stringify(rows.slice(0, 2)));
console.log('byes sample:', JSON.stringify(rows.filter((r) => r.byes).slice(0, 4)));
console.log('school count:', rows.filter((r) => r.school).length);

// ------------------------------------------------------------ compare roster
const raw = fs.readFileSync(path.join(dataDir, 'players.txt'), 'utf8');
const old = raw.split('\n').map((l) => l.trim())
  .filter((l) => l.startsWith('|') && !/^\|\s*-/.test(l)).slice(1)
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()))
  .map((c) => ({ name: c[0], rating: c[1] ? Number(c[1]) : null, byes: c[2], proj: c[3], uscf: c[4] }));
const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');

const oldByUscf = new Map(old.filter((p) => p.uscf && p.uscf !== '0').map((p) => [p.uscf, p]));
const oldByName = new Map(old.map((p) => [norm(p.name), p]));

const added = [], dropped = [], changed = [];
const seen = new Set();
for (const r of rows) {
  const p = oldByUscf.get(r.uscf) ?? oldByName.get(norm(r.name));
  if (p) {
    seen.add(p);
    const ratingChange = (p.rating ?? '') !== (r.rating ?? '') ? `${p.rating ?? 'unrated'} -> ${r.rating || 'unrated'}` : '';
    const byeChange = (p.byes || '') !== (r.byes || '') ? `byes ${p.byes || 'none'} -> ${r.byes || 'none'}` : '';
    const nameChange = norm(p.name) !== norm(r.name) ? `${p.name} -> ${r.name}` : '';
    if (ratingChange || byeChange || nameChange) changed.push({ name: r.name, ratingChange, byeChange, nameChange });
  } else added.push(r);
}
for (const p of old) if (!seen.has(p)) dropped.push(p.name);

console.log(`\nadded: ${added.length}`, added.map((a) => `${a.name} (${a.rating || 'unrated'}, ${a.uscf || 'no id'})`).join('; '));
console.log(`dropped: ${dropped.length}`, dropped.join('; '));
console.log(`changed: ${changed.length}`, changed.map((c) => `${c.name}: ${[c.nameChange, c.ratingChange, c.byeChange].filter(Boolean).join(', ')}`).join('; '));

// teams compare
const teamFile = path.join(dataDir, 'teams.csv');
const oldTeams = new Map();
if (fs.existsSync(teamFile)) {
  for (const line of fs.readFileSync(teamFile, 'utf8').split(/\r?\n/)) {
    const [id, ...rest] = line.split(',');
    if (id && rest.length) oldTeams.set(id.trim(), rest.join(',').trim());
  }
}
const newTeams = new Map(rows.filter((r) => r.school && r.uscf).map((r) => [r.uscf, r.school]));
let teamDiff = 0;
for (const [id, school] of newTeams) if (oldTeams.get(id) !== school) teamDiff++;
for (const id of oldTeams.keys()) if (!newTeams.has(id)) teamDiff++;
console.log(`team changes: ${teamDiff} (old ${oldTeams.size} players with school, new ${newTeams.size})`);

if (WRITE) {
  const csv = ['Name,Rating,USCF ID,State,Byes,School', ...rows.map((r) =>
    [r.name, r.rating, r.uscf, r.state, r.byes, r.school].map((v) => (/[",]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(','))].join('\r\n');
  fs.writeFileSync(path.join(dataDir, 'entry-2nd-grade.csv'), csv + '\r\n');
  fs.writeFileSync(teamFile, [...newTeams].map(([id, s]) => `${id}, ${s}`).join('\n') + '\n');

  // players.txt takes the entry-list names (the corrected ones) and keeps the projected points
  const byUscfRow = new Map(rows.filter((r) => r.uscf).map((r) => [r.uscf, r]));
  const byNameRow = new Map(rows.map((r) => [norm(r.name), r]));
  const taken = new Set();
  const outRows = [];
  for (const p of old) {
    const r = byUscfRow.get(p.uscf) ?? byNameRow.get(norm(p.name));
    if (!r) continue;
    taken.add(r);
    outRows.push([r.name, r.rating || '', r.byes, p.proj, r.uscf || p.uscf]);
  }
  // use the same straight-line fit as the simulator for a new player
  let intercept = -467, slope = 367;
  try {
    const meta = JSON.parse(fs.readFileSync(path.join(root, '..', 'data.json'), 'utf8')).meta;
    if (meta.fit && meta.fit.slope) { intercept = meta.fit.intercept; slope = meta.fit.slope; }
  } catch (e) { /* no built data yet */ }
  for (const r of rows) {
    if (taken.has(r)) continue;
    const proj = r.rating ? Math.max(0, Math.min(7, (r.rating - intercept) / slope)) : 3;
    outRows.push([r.name, r.rating || '', r.byes, proj.toFixed(1), r.uscf]);
  }
  const table = ['| Name | Rating | Byes | Proj Pts | USCF ID |', '| --- | --- | --- | --- | --- |',
    ...outRows.map((c) => `| ${c.join(' | ')} |`)].join('\n') + '\n';
  fs.writeFileSync(path.join(dataDir, 'players.txt'), table);
  console.log(`wrote entry-2nd-grade.csv (${rows.length} players), teams.csv (${newTeams.size} players), players.txt (${outRows.length} rows)`);
}
