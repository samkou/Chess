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
// A roster player with no US Chess id on the entry list (uscf '0') may
// still play under a temporary id on the standings page (Isabella
// Fonnett, 33449170). Match by name there, so her games seed too.
const byStandId = new Map(byId);
function rosterPlayerForStandId(id, name) {
  if (byStandId.has(id)) return byStandId.get(id);
  const p = name ? byName.get(norm(name)) : null;
  if (p && (!p.uscf || p.uscf === '0')) { byStandId.set(id, p); return p; }
  return null;
}

// ------------------------------------------------------------- the standings
// The standings page carries the US Chess id, which is how a board finds its
// player. The pairings page only has the printed name. It also carries one
// code per round, such as W136w, X236w, F113b, H or D45w: the letter is the
// result, the number is the opponent's place that day, and the last letter is
// the color the player had. X is a win with no game (an absent opponent),
// F is a loss with no game, H is a half-point bye.
const stand = await get('STANDINGS');
const nameToId = new Map();
const standRows = [];
for (const c of rows(stand.html)) {
  if (c.length < 7 || !/^\d+$/.test(c[2] || '')) continue;
  nameToId.set(norm(c[1]), c[2]);
}
for (const c of rows(stand.html)) {
  // columns: 0 place, 1 name, 2 id, 3 grade, 4 team code, 5 state, 6 rating,
  // 7..13 the seven round codes, then points and the printed tiebreak scores
  if (c.length < 15 || !/^\d+$/.test(c[0] || '') || !/^\d+$/.test(c[2] || '')) continue;
  standRows.push({
    place: Number(c[0]),
    id: c[2],
    name: c[1],
    codes: c.slice(7, 14),
    pts: Number(c[14]),
  });
}
const standByPlace = new Map(standRows.map((r) => [r.place, r]));
// the round a code belongs to: its index in the row, not the digits in it
const readCode = (code) => {
  const m = /^([WLDFHXUBZyz])\s*(\d*)\s*([wb])?$/i.exec(String(code || '').trim());
  if (!m) return null;
  return { letter: m[1].toUpperCase(), oppPlace: m[2] ? Number(m[2]) : null, color: m[3] || null };
};
// points and played-or-not for one standings code. X and F are decided games,
// so they must never stay "no result": that would hold up every later round.
const codePoints = (letter) => ({ W: 1, X: 1, L: 0, F: 0, D: 0.5, H: 0.5, B: 1 }[letter] ?? null);
const codePlayed = (letter) => ['W', 'L', 'D', 'U'].includes(letter);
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
  // a forfeit win or loss is a finished game on the pairings page too
  if (/^(x|f|forfeit)$/i.test(t)) return /^f/i.test(t) ? 0 : 1;
  return null; // H, U, a bye and so on stay "no result" here
};

const rounds = {};
// The pairings page prints only the next round, so it overwrites the rounds
// before it. Keep the old file's finished rounds (results posted), and take
// only rounds the page prints now. Round 1 boards for the engine come from
// the merged rounds, so they survive too.
const outPath0 = path.join(root, 'published', `${slug}.json`);
if (fs.existsSync(outPath0)) {
  try {
    const prev = JSON.parse(fs.readFileSync(outPath0, 'utf8'));
    for (const [r, list] of Object.entries(prev.rounds || {})) {
      const finished = list.some((b) => b.res != null);
      if (finished) rounds[r] = list;
    }
  } catch { /* start fresh */ }
}
// the pairings page prints only the next round, so an earlier printed round
// keeps its lines; a round printed now replaces them below only if the page
// also prints results for it. To be safe, clear any kept round the page is
// about to print again before the loop fills it.
const missing = new Map();
let boards = 0, withResult = 0, byes = 0, badCells = 0;
const clearedRounds = new Set();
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
  // The standings codes settle boards the pairings page has not filled in
  // yet, and forfeits in particular: X236w against F113b is one board.
  const rowW = standRows.find((r) => r.id === wp.uscf);
  const rowB = standRows.find((r) => r.id === bp.uscf);
  const infoW = readCode(rowW ? rowW.codes[rd - 1] : null);
  const infoB = readCode(rowB ? rowB.codes[rd - 1] : null);
  // The page now prints this round: drop the kept copy from the old file so
  // the fresh lines below are the only ones for it.
  if (clearedRounds.has(rd)) { /* already cleared */ }
  else {
    if (rounds[rd]) delete rounds[rd];
    clearedRounds.add(rd);
  }
  const forfeit = (infoW && infoW.letter === 'X' && infoB && infoB.letter === 'F')
    || (infoW && infoW.letter === 'F' && infoB && infoB.letter === 'X');
  if (forfeit) {
    (rounds[rd] ||= []).push({ bd, w: pidOf(wp), b: pidOf(bp), res: infoW.letter === 'X' ? 1 : 0, kind: 'forfeit' });
    withResult++;
    boards++;
    continue;
  }
  // An X against an H is not a forfeit. It is the odd-man case the pairings
  // page still prints as a board: one player took a free point (X) and the
  // other a half-point bye (H). Split it into two no-game lines, so neither
  // player is marked as having played, and the board number stays with the
  // free point. Benny Olson (H) against Liyana Dar (X) is one such board.
  const xhSplit = infoW && infoB && ((infoW.letter === 'X' && infoB.letter === 'H')
    || (infoB.letter === 'X' && infoW.letter === 'H'));
  if (xhSplit) {
    const freePid = infoW.letter === 'X' ? pidOf(wp) : pidOf(bp);
    const halfPid = infoW.letter === 'X' ? pidOf(bp) : pidOf(wp);
    (rounds[rd] ||= []).push({ bd, w: freePid, b: null, res: 1, kind: 'bye' });
    (rounds[rd] ||= []).push({ bd: null, w: halfPid, b: null, res: 0.5, kind: 'bye' });
    withResult += 2;
    byes += 2;
    boards++;
    continue;
  }
  const resW = readResult(c[2]);
  const resB = readResult(c[5]);
  // The standings codes carry the official result. When both codes are played
  // results and they agree with each other, take the result from the codes,
  // because a printed result cell is wrong now and then (board 735 of round 5
  // printed 1 and 0.5). The place in a code is the place from the last round,
  // so it cannot be checked against today's standings place.
  const codesPair = infoW && infoB && ((infoW.letter === 'W' && infoB.letter === 'L')
    || (infoW.letter === 'L' && infoB.letter === 'W')
    || (infoW.letter === 'D' && infoB.letter === 'D'))
    || (infoW && infoB && (infoW.letter === 'X' && infoB.letter === 'F'));
  const codesAgree = codesPair;
  let res = null;
  if (codesAgree && codePlayed(infoW.letter) && codePoints(infoW.letter) != null) res = codePoints(infoW.letter);
  if (res != null && resW != null && res !== resW) {
    badCells++;
    if (badCells <= 10) console.log(`result cell differs from code: board ${bd} round ${rd} (${w.name} vs ${b.name})`);
  }
  // the page prints the white result in the left Res cell and the black one
  // in the right cell; either one alone is enough
  if (res == null) res = resW;
  if (res == null && resB != null) res = 1 - resB;
  if (res == null && infoW && codePlayed(infoW.letter)) res = codePoints(infoW.letter);
  if (res != null) withResult++;
  (rounds[rd] ||= []).push({ bd, w: pidOf(wp), b: pidOf(bp), res, kind: 'game' });
  boards++;
}

if (badCells) console.log(`printed result cells that differ from the standings codes: ${badCells}`);

// Build a finished round from the standings codes alone. The pairings page
// prints only the next round, so once a round ends its boards vanish from
// that page. Each played code names the opponent by place (for example
// W45b), and the opponent's row names back, which checks the pair. Colours
// come from the last letter. A round is built only when its codes add up
// to the printed points for every player; future requested byes (H, B, U)
// printed ahead of their round fail that test and are not built.
// The last finished round: at least half the field has a played-game code
// (W, L, D, X or F) in it. A future round has none, only requested byes.
let lastFinished = 0;
for (let rd = 1; rd <= 7; rd++) {
  const c = standRows.filter((r) => {
    const i = readCode(r.codes[rd - 1]);
    return i && ['W', 'L', 'D', 'X', 'F'].includes(i.letter);
  }).length;
  if (c >= Math.floor(standRows.length / 2)) lastFinished = rd;
}

function buildRoundFromCodes(rd) {
  if (rd > lastFinished) return null;
  const idx = rd - 1;
  const done = new Set();
  const lines = [];
  const playerOf = (row) => rosterPlayerForStandId(row.id, row.name);
  // Points check. A player with a code this round has a code in every round
  // up to it, and the points up to it do not pass the printed total (the
  // total counts the later finished rounds too). A player with no code this
  // round has stopped: the points of the codes he or she has do add up to
  // the total, and no later round carries a result code.
  for (const row of standRows) {
    const info = readCode(row.codes[idx]);
    let sum = 0;
    for (let k = 0; k <= idx; k++) {
      const ci = readCode(row.codes[k]);
      if (ci) { const pts = codePoints(ci.letter); if (pts != null) sum += pts; }
    }
    if (info) {
      for (let k = 0; k < idx; k++) {
        const ci = readCode(row.codes[k]);
        if (!ci || codePoints(ci.letter) == null) return null;
      }
      if (codePoints(info.letter) == null || sum > row.pts + 0.01) return null;
    } else {
      const later = row.codes.slice(idx + 1).some((c) => {
        const ci = readCode(c);
        return ci && codePoints(ci.letter) != null;
      });
      if (later || Math.abs(sum - row.pts) > 0.01) return null;
    }
  }
  for (const row of standRows) {
    const p = playerOf(row);
    if (!p || done.has(row.id)) continue;
    const info = readCode(row.codes[idx]);
    if (!info) {
      lines.push({ bd: null, w: pidOf(p), b: null, res: 0, kind: 'out' });
      done.add(row.id);
      continue;
    }
    if (info.letter === 'W' || info.letter === 'L' || info.letter === 'D') {
      const opp = standByPlace.get(info.oppPlace);
      const op = opp && playerOf(opp);
      // An opponent with no roster entry cannot be a board the page can
      // seed: skip the pair. The rostered player's point still counts
      // in buildLiveState's odd-man bye sweep.
      if (!op) { done.add(row.id); if (opp) done.add(opp.id); continue; }
      if (!opp || done.has(opp.id)) return null;
      const oi = readCode(opp.codes[idx]);
      if (!oi || oi.oppPlace !== row.place) return null;
      if (!((info.letter === 'W' && oi.letter === 'L') || (info.letter === 'L' && oi.letter === 'W')
        || (info.letter === 'D' && oi.letter === 'D'))) return null;
      const res = codePoints(info.letter);
      const whiteP = info.color === 'w' ? p : info.color === 'b' ? op : null;
      const blackP = info.color === 'w' ? op : info.color === 'b' ? p : null;
      if (!whiteP || !blackP) return null;
      lines.push({ bd: null, w: pidOf(whiteP), b: pidOf(blackP), res: info.color === 'w' ? res : 1 - res, kind: 'game' });
      done.add(row.id); done.add(opp.id);
    } else if (info.letter === 'X' || info.letter === 'F') {
      // a forfeit against a named opponent who also has a code for the round
      const opp = info.oppPlace != null ? standByPlace.get(info.oppPlace) : null;
      const op = opp && playerOf(opp);
      const oi = opp ? readCode(opp.codes[idx]) : null;
      const isForfeitPair = op && oi && ((info.letter === 'X' && oi.letter === 'F') || (info.letter === 'F' && oi.letter === 'X'));
      if (isForfeitPair) {
        if (done.has(opp.id)) return null;
        const whiteP = info.color === 'w' ? p : info.color === 'b' ? op : null;
        const blackP = info.color === 'w' ? op : info.color === 'b' ? p : null;
        if (!whiteP || !blackP) return null;
        lines.push({ bd: null, w: pidOf(whiteP), b: pidOf(blackP), res: info.color === 'w' ? codePoints(info.letter) : 1 - codePoints(info.letter), kind: 'forfeit' });
        done.add(row.id); done.add(opp.id);
      } else {
        lines.push({ bd: null, w: pidOf(p), b: null, res: codePoints(info.letter), kind: 'bye' });
        done.add(row.id);
      }
    } else if (info.letter === 'H' || info.letter === 'B') {
      lines.push({ bd: null, w: pidOf(p), b: null, res: codePoints(info.letter), kind: 'bye' });
      done.add(row.id);
    } else {
      return null;
    }
  }
  // a player with no code this round has left the event (only when every
  // other player checked out, so a partial page never marks withdrawals)
  for (const row of standRows) {
    if (done.has(row.id)) continue;
    const p = playerOf(row);
    if (!p) continue;
    if (readCode(row.codes[idx])) return null;
    lines.push({ bd: null, w: pidOf(p), b: null, res: 0, kind: 'out' });
    done.add(row.id);
  }
  return lines;
}

for (let rd = 1; rd <= 7; rd++) {
  const built = buildRoundFromCodes(rd);
  if (!built) { if (rd === 1) console.log('no standings-built round 1 (kept copy stands)'); continue; }
  const kept = rounds[rd];
  const keptGames = kept ? kept.filter((b) => b.kind === 'game' || b.kind === 'forfeit').length : 0;
  const keptFinished = kept ? kept.filter((b) => b.res != null).length : 0;
  const builtGames = built.filter((b) => b.kind === 'game' || b.kind === 'forfeit').length;
  const keptGameFin = kept ? kept.filter((b) => (b.kind === 'game' || b.kind === 'forfeit') && b.res != null).length : 0;
  // A finished round comes from the standings codes: they carry the official
  // score of every player, and the points check above passed. Keep the printed
  // board numbers where the same pair appears, so the board list stays whole.
  if (kept && keptGames > 0 && rd > lastFinished && keptGames >= builtGames) continue;
  if (kept) {
    const bdOf = new Map();
    const key = (b) => (b.w < b.b ? `${b.w}|${b.b}` : `${b.b}|${b.w}`);
    for (const b of kept) if (b.w && b.b && b.bd != null) bdOf.set(key(b), b.bd);
    for (const b of built) if (b.w && b.b && b.bd == null && bdOf.has(key(b))) b.bd = bdOf.get(key(b));
  }
  rounds[rd] = built;
  console.log(`round ${rd} built from standings codes: ${built.length} lines`);
}

// Resolve a lone X (the opponent never checked in, so there was no board to
// print) and a lone H (a half-point bye that the pairings page did not list)
// into bye lines, so they stand in the results. Players already on a printed
// board keep that board; a player on an X/F board against a printed opponent
// was handled above and never reaches this list.
const seenInRound = new Map();
for (const [rd, list] of Object.entries(rounds)) {
  const seen = new Set();
  for (const b of list) { if (b.w) seen.add(b.w); if (b.b) seen.add(b.b); }
  seenInRound.set(Number(rd), seen);
}
const xPlayers = new Set();
for (const row of standRows) {
  const p = byId.get(row.id) || null;
  if (!p) continue;
  row.codes.forEach((code, idx) => {
    const info = readCode(code);
    if (!info) return;
    const rd = idx + 1;
    // The page prints a future requested bye (H) ahead of its round, so a
    // code alone proves nothing. Only turn a code into a line when the
    // player's points already include it, that is, when the points of the
    // codes up to this round add up to the printed total.
    let sum = 0, ok = true;
    for (let k = 0; k <= idx; k++) {
      const ci = readCode(row.codes[k]);
      const pts = ci ? codePoints(ci.letter) : null;
      if (pts == null) { ok = false; break; }
      sum += pts;
    }
    if (!ok || Math.abs(sum - row.pts) > 0.01) return;
    const seen = seenInRound.get(rd);
    const pid = pidOf(p);
    if (seen && seen.has(pid)) return;
    // an X or H with no board: a free point, or a half point, with no game
    if (info.letter === 'X' || info.letter === 'H') {
      (rounds[rd] ||= []).push({ bd: null, w: pid, b: null, res: info.letter === 'X' ? 1 : 0.5, kind: 'bye' });
      if (info.letter === 'X') xPlayers.add(row.id);
      byes++;
      withResult++;
      if (seen) seen.add(pid);
    } else if (info.letter === 'F' && !info.oppPlace) {
      (rounds[rd] ||= []).push({ bd: null, w: pid, b: null, res: 0, kind: 'bye' });
      byes++;
      withResult++;
      if (seen) seen.add(pid);
    }
  });
}
if (xPlayers.size) console.log(`unpaired free-point byes (lone X): ${[...xPlayers].join(', ')}`);

// A lone requested bye on the pairings page of the pending round (a half
// point, with no board) must not be read as a finished round. Its res is
// the default 0.5 from the bye branch above, and buildLiveState would
// stop at it if the forecast started there.
{
  const pr = Math.max(...Object.keys(rounds).filter((k) => (rounds[k] || []).some((b) => b.kind === 'game')).map(Number), 0);
  const list = pr ? rounds[pr] : null;
  if (list && list.filter((b) => b.kind === 'game').every((b) => b.res == null)) {
    for (const b of list) if (b.kind === 'bye' && b.bd == null) b.res = null;
  }
}

// A player the printed round does not pair, and whose standings row has no
// code for that round, has left the event. Mark the round as withdrawn, so the
// live forecast keeps the current score and does not pair the player again.
const printed = Math.max(...Object.keys(rounds).map(Number));
const pendingRound = (rounds[printed] || []).every((b) => b.res == null);
if (pendingRound) {
  const seen = seenInRound.get(printed) || new Set();
  let outs = 0;
  for (const p of data.players) {
    const pid = pidOf(p);
    if (seen.has(pid)) continue;
    // players without a US Chess id are found by name on the standings page
    let row = p.uscf && p.uscf !== '0' ? standRows.find((r) => r.id === p.uscf) : null;
    if (!row) {
      const id = nameToId.get(norm(p.name));
      if (id) row = standRows.find((r) => r.id === id);
    }
    if (!row) continue;
    if (readCode(row.codes[printed - 1])) continue;
    (rounds[printed] ||= []).push({ bd: null, w: pid, b: null, res: 0, kind: 'out' });
    seen.add(pid);
    outs++;
  }
  if (outs) console.log(`withdrawn before round ${printed}: ${outs}`);
}

for (const r of Object.keys(rounds)) {
  rounds[r].sort((a, b) => (a.bd ?? 1e9) - (b.bd ?? 1e9));
}

// The engine reads one board per line as "White name|Black name" and plays
// those exact boards in round 1, with the printed colors.
const nameById = new Map();
for (const p of data.players) nameById.set(pidOf(p), p.name);
  // A forfeit is still a printed board, so it stays in the round 1 list.
  // The X (no opponent) and H (half-point bye) players keep off that list:
  // they had no board, and the engine gives them the bye on its own.
  const r1 = (rounds[1] || []).filter((b) => b.kind === 'game' || b.kind === 'forfeit').map((b) => `${nameById.get(b.w)}|${nameById.get(b.b)}`);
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
