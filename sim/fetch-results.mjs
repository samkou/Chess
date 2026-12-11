// Read the official US Chess pairings and standings pages for one grade
// section and write published/<slug>.json, the pairings file the page loads.
//
//   node sim/fetch-results.mjs                 (2nd grade)
//   node sim/fetch-results.mjs --xsection 3 --grade "3rd Grade"
//
// The file holds every board of every round that the page lists. A board with
// no result yet has "res": null, so the page can show the pairing and still
// know the game is not finished. Run it again after each round; the next
// deploy then shows the new boards and results.
import fs from 'node:fs';
import path from 'node:path';

const root = path.join(path.dirname(new URL(import.meta.url).pathname), '..');
const args = process.argv.slice(2);
const arg = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const BASE = 'https://uschess.org/results/2026/k12/';
const xsection = arg('xsection', '2');
const grade = arg('grade', '2nd Grade');
const slug = grade.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

const decode = (s) => String(s)
  .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
  .replace(/&#(\d+);/g, (_, d) => String.fromCharCode(Number(d)));
const text = (s) => decode(s.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
const norm = (s) => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');

async function get(page) {
  const url = `${BASE}?page=${page}&xsection=${xsection}`;
  const r = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0 (chess forecast)' } });
  if (!r.ok) throw new Error(`${page}: http ${r.status}`);
  return { url, html: await r.text() };
}

function rows(html) {
  const out = [];
  for (const chunk of html.split(/<tr\b/i).slice(1)) {
    const row = chunk.split(/<\/tr>/i)[0];
    const cells = [...row.matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)].map((m) => text(m[1]));
    if (cells.length) out.push(cells);
  }
  return out;
}

// ---------------------------------------------------------------- the roster
const rosterFile = path.join(root, xsection === '2' ? 'data.json' : `data/sections/${slug}/data.json`);
const data = JSON.parse(fs.readFileSync(rosterFile, 'utf8'));
const pidOf = (p) => (p.uscf && p.uscf !== '0' ? 'u' + p.uscf : 'n' + norm(p.name));
const byId = new Map();
const byName = new Map();
for (const p of data.players) {
  if (p.uscf && p.uscf !== '0') byId.set(p.uscf, p);
  byName.set(norm(p.name), p);
}

// ------------------------------------------------------------- the standings
// The standings page carries the US Chess id, which is how a board finds its
// player. The pairings page only has the printed name.
const stand = await get('STANDINGS');
const nameToId = new Map();
for (const c of rows(stand.html)) {
  if (c.length < 7 || !/^\d+$/.test(c[2] || '')) continue;
  nameToId.set(norm(c[1]), c[2]);
}
console.log(`standings: ${nameToId.size} ids`);

// -------------------------------------------------------------- the pairings
const pair = await get('PAIRINGS');
const parseName = (s) => {
  const m = /^(.*?)\s*\(([^,]*),\s*([^)]*)\)\s*$/.exec(s);
  return m ? { name: m[1].trim(), rating: /^\d+$/.test(m[3]) ? Number(m[3]) : null } : { name: s, rating: null };
};
const readResult = (s) => {
  const t = s.trim();
  if (!t) return null;
  if (/^(1|w|win|\+)$/i.test(t)) return 1;
  if (/^(0|l|loss|-)$/i.test(t)) return 0;
  if (/^(½|1\/2|\.5|0\.5|d|draw|=)$/i.test(t)) return 0.5;
  return null; // H, X, U, a bye and so on stay "no result"
};

const rounds = {};
const missing = new Map();
let boards = 0, withResult = 0, byes = 0;
for (const c of rows(pair.html)) {
  if (c.length < 7) continue;
  const rd = Number(c[0]);
  if (!(rd >= 1 && rd <= 7)) continue;
  const bd = Number(String(c[1]).replace(/\D/g, ''));
  const w = parseName(c[3]);
  const b = parseName(c[6]);
  if (!w.name || !b.name) continue;
  // "Sam Hawkins … Requested Bye" has no board number
  if (/^(requested|half|full|zero)?\s*(point\s*)?bye$/i.test(b.name)) {
    const wp = nameToId.get(norm(w.name));
    const p = (wp && byId.get(wp)) || byName.get(norm(w.name));
    if (!p) { missing.set(w.name, (missing.get(w.name) || 0) + 1); continue; }
    const r = readResult(c[2]) ?? readResult(c[5]) ?? 0.5;
    (rounds[rd] ||= []).push({ bd: null, w: pidOf(p), b: null, res: r, kind: 'bye' });
    byes++;
    if (r != null) withResult++;
    continue;
  }
  if (!bd) continue;
  const find = (o) => {
    const id = nameToId.get(norm(o.name));
    const p = (id && byId.get(id)) || byName.get(norm(o.name));
    if (!p) { missing.set(o.name, (missing.get(o.name) || 0) + 1); return null; }
    return p;
  };
  const wp = find(w), bp = find(b);
  if (!wp || !bp) continue;
  const resW = readResult(c[2]);
  const resB = readResult(c[5]);
  // the page prints the white result in the left Res cell and the black one
  // in the right cell; either one alone is enough, and they agree
  let res = resW;
  if (res == null && resB != null) res = 1 - resB;
  if (res != null) withResult++;
  (rounds[rd] ||= []).push({ bd, w: pidOf(wp), b: pidOf(bp), res, kind: 'game' });
  boards++;
}

for (const r of Object.keys(rounds)) {
  rounds[r].sort((a, b) => (a.bd ?? 1e9) - (b.bd ?? 1e9));
}

// The engine reads one board per line as "White name|Black name" and plays
// those exact boards in round 1, with the printed colors.
const nameById = new Map();
for (const p of data.players) nameById.set(pidOf(p), p.name);
const r1 = (rounds[1] || []).map((b) => (b.kind === 'bye'
  ? `${nameById.get(b.w)}|bye|${b.res == null ? 0.5 : b.res}`
  : `${nameById.get(b.w)}|${nameById.get(b.b)}`));
const pairFile = path.join(root, 'published', `${slug}-round1.txt`);
fs.writeFileSync(pairFile, r1.join('\n') + '\n');

const outFile = path.join(root, 'published', `${slug}.json`);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
const payload = {
  section: grade,
  xsection,
  source: pair.url,
  fetched: new Date().toISOString(),
  rounds,
  boards,
  byes,
  results: withResult,
};
fs.writeFileSync(outFile, JSON.stringify(payload, null, 0) + '\n');
console.log(`${grade}: ${boards} boards and ${byes} bye line(s) in ${Object.keys(rounds).length} round(s) → ${path.relative(root, outFile)}`);
console.log('boards per round:', Object.entries(rounds).map(([r, l]) => `R${r}:${l.length}`).join(' '));
console.log(`results posted: ${withResult}`);
if (missing.size) console.log('names not in the roster:', [...missing.keys()].join('; '));
