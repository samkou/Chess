// Monte Carlo Swiss simulation.
// Pairing follows the US Chess rules (7th edition, chapter 2):
//   27A1 no repeat opponents, 27A2 equal scores, 27A3 upper half vs lower half,
//   27A4/27A5 colors, 28A pairing numbers, 28J first round, 28L full-point bye,
//   29C1 upper half vs lower half in a score group, 29C2 transpositions,
//   29D1 odd player drops to the next group, 29E color allocation (29E3-29E5f),
//   28N teammates (= same school) should not meet if a pairing can avoid it.
// Prizes use the US Chess tiebreaks: Modified Median, then Solkoff, then cumulative,
// then head-to-head, then a random draw.
// Output: data.json for the web app.

import fs from 'node:fs';
import path from 'node:path';

const ROUNDS = 7;
let SIMS = 1000; // set by --sims
const SEED = 20261208;
const BYE_POINTS = 1;        // 28L, a bye is a full-point bye
const HALF_BYE_POINTS = 0.5; // requested half-point bye
const DRAW_BASE = 0.15;      // draw rate at equal rating (2nd graders draw rarely)
const DRAW_DECAY = 200;      // draw rate falls with rating gap
// The 2025 K-12 2nd grade section (see sim/backtest.mjs) spread out about 1.3
// times more than the old model, so these form settings are 10% wider now.
const GAME_SD = 0;           // the Elo curve already holds the game noise
const FORM_SD_MAX = 340;     // smooth tournament form spread: 340 at rating 0
const FORM_SD_SLOPE = 0.14;  // and 0.14 less for each rating point
const FORM_SD_MIN = 160;
const FORM_SD_UNRATED = 360; // unrated children: the estimate is less certain
const WEEK_SHOCK_P = 0;      // no separate weekly shock: it double-counted form
const WEEK_SHOCK_Z = 0;
const TREND_WEIGHT = 0.25;   // part of the organizer's over-projection that becomes a rating bias
const TOP_OPPONENTS = 12;    // per player, overall most likely opponents
const TOP_PER_ROUND = 5;     // per player, per round
const WHITE = 1;
const BLACK = 2;
const LAST_YEAR_WEIGHT = 25; // rating points of trend per point above 3.5 last year
const LAST_YEAR_CAP = 60;    // the trend term cannot go past this
// The official award list, new.uschess.org/k12-2026-championships/sections-and-prizes
const PRIZE_RULES = {
  'Kindergarten': { medals: 10, trophies: 5, bands: [[800, 999], [600, 799], [400, 599]] },
  '1st Grade': { medals: 15, trophies: 5, bands: [[800, 999], [600, 799], [400, 599]] },
  '2nd Grade': { medals: 25, trophies: 10, bands: [[1000, 1299], [700, 999], [400, 699]] },
  '3rd Grade': { medals: 25, trophies: 10, bands: [[1000, 1299], [700, 999], [400, 699]] },
  '4th Grade': { medals: 25, trophies: 10, bands: [[1100, 1399], [800, 1099], [500, 799]] },
  '5th Grade': { medals: 30, trophies: 10, bands: [[1100, 1399], [800, 1099], [500, 799]] },
  '6th Grade': { medals: 25, trophies: 10, bands: [[1400, 1699], [1100, 1399], [800, 1099]] },
  '7th Grade': { medals: 20, trophies: 10, bands: [[1400, 1699], [1100, 1399], [800, 1099]] },
  '8th Grade': { medals: 20, trophies: 10, bands: [[1400, 1699], [1100, 1399], [800, 1099]] },
  '9th Grade': { medals: 15, trophies: 5, bands: [[1600, 1899], [1300, 1599], [1000, 1299]] },
  '10th Grade': { medals: 10, trophies: 5, bands: [[1600, 1899], [1300, 1599], [1000, 1299]] },
  '11th Grade': { medals: 10, trophies: 5, bands: [[1600, 1899], [1300, 1599], [1000, 1299]] },
  '12th Grade': { medals: 10, trophies: 5, bands: [[1600, 1899], [1300, 1599], [1000, 1299]] },
};

const root = path.dirname(new URL(import.meta.url).pathname);
const args = process.argv.slice(2);
const argVal = (k, d) => {
  const i = args.indexOf('--' + k);
  return i >= 0 && args[i + 1] ? args[i + 1] : d;
};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const section = argVal('section', '2nd Grade');
// the 2026 regulations declare accelerated pairings for these sections
const ACCELERATED = ['3rd Grade', '4th Grade', '5th Grade'].includes(section);
const RULES = PRIZE_RULES[section] || PRIZE_RULES['2nd Grade'];
const MEDAL_PLACES = RULES.medals;   // individual medals, plus ties for the last place
const TEAM_TROPHIES = RULES.trophies; // team trophies
const CLASS_BANDS = RULES.bands;
const CLASS_NAMES = CLASS_BANDS.map(([lo, hi]) => `${lo}-${hi}`)
  .concat([`Under ${CLASS_BANDS[CLASS_BANDS.length - 1][0]} / Unrated`]);
const SIMS_ARG = Number(argVal('sims', 1000));
if (Number.isFinite(SIMS_ARG) && SIMS_ARG > 0) SIMS = Math.round(SIMS_ARG);
const LIVE = argVal('live', '1') !== '0';
// The per-run detail (score matrix, round matrix) grows with the run count, so it
// is kept for the first DETAIL_SIMS runs only. All the totals use every run.
const DETAIL_SIMS = Math.min(SIMS, Number(argVal('detail', SIMS)) || SIMS);
const inputDir = argVal('input', section === '2nd Grade'
  ? path.join(root, '..', 'data')
  : path.join(root, '..', 'data', 'sections', slug(section)));
const outPath = argVal('out', path.join(root, '..', 'data.json'));

// ---------------------------------------------------------------- parse input
const raw = fs.readFileSync(path.join(inputDir, 'players.txt'), 'utf8');
const rows = raw.split('\n')
  .map((l) => l.trim())
  .filter((l) => l.startsWith('|') && !/^\|\s*-/.test(l))
  .slice(1) // header
  .map((l) => l.split('|').slice(1, -1).map((c) => c.trim()));

const players = rows.map((c, idx) => {
  const name = c[0];
  const rating = c[1] ? Number(c[1]) : null;
  const byeRaw = c[2] || '';
  const proj = c[3] ? Number(c[3]) : null;
  const uscf = c[4] || '';
  // the entry list shows the round of each half-point bye ("6" = round 6)
  const halfRaw = /^0pt/i.test(byeRaw) ? '' : byeRaw;
  const halfByeRounds = [...new Set((halfRaw.match(/\d+/g) || []).map(Number))]
    .filter((r) => r >= 1 && r <= ROUNDS).slice(0, 2).sort((a, b) => a - b);
  const halfByes = halfByeRounds.length;
  let zeroRounds = [];
  const m = byeRaw.match(/^0pt:\s*(\d+)/i);
  if (m) zeroRounds = [Number(m[1])];
  return { idx, name, rating, proj, uscf, halfByes, halfByeRounds, zeroRounds, unrated: rating == null };
});

// -------------------------------------------------- estimate unrated ratings
const rated = players.filter((p) => p.rating != null);
const mx = rated.reduce((a, p) => a + (p.proj || 3), 0) / rated.length;
const my = rated.reduce((a, p) => a + p.rating, 0) / rated.length;
let sxy = 0, sxx = 0;
for (const p of rated) {
  const x = p.proj || 3;
  sxy += (x - mx) * (p.rating - my);
  sxx += (x - mx) ** 2;
}
const slope = sxx ? sxy / sxx : 0;
const intercept = my - slope * mx;
for (const p of players) {
  if (p.proj == null) p.proj = +Math.max(0, Math.min(ROUNDS, (p.rating - intercept) / slope)).toFixed(1);
  if (p.rating == null) p.rating = Math.max(100, Math.round(intercept + slope * p.proj));
}

// optional team list: one line per player: "USCFID, Team name" (or "Name, Team")
const teamMap = new Map();
{
  const teamFile = path.join(inputDir, 'teams.csv');
  if (fs.existsSync(teamFile)) {
    const normName = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]/g, '');
    const byName = new Map(players.map((p) => [normName(p.name), p]));
    const byUscf = new Map(players.filter((p) => p.uscf && p.uscf !== '0').map((p) => [p.uscf, p]));
    for (const line of fs.readFileSync(teamFile, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t) continue;
      const parts = t.split(/[,\t;]/).map((s) => s.replace(/^"|"$/g, '').trim()).filter(Boolean);
      if (parts.length < 2) continue;
      if (/^(player|name)$/i.test(parts[0]) && /^team/i.test(parts[1])) continue;
      const team = parts.slice(1).join(', ');
      const p = byName.get(normName(parts[0])) ?? byUscf.get(parts[0]);
      if (p) teamMap.set(p.idx, team);
    }
  }
}

const N = players.length;
console.log(`${section}: ${N} players, rated ${rated.length}, unrated ${N - rated.length}, teams ${teamMap.size}`);
console.log(`unrated fit: rating = ${intercept.toFixed(0)} + ${slope.toFixed(0)} * projPts`);

// ------------------------------------------------------------- prize classes
// A rating above the top class band wins no class prize (as the award list says).
const classOf = new Int8Array(N).fill(-1);
for (let i = 0; i < N; i++) {
  const p = players[i];
  if (p.unrated) { classOf[i] = CLASS_NAMES.length - 1; continue; }
  for (let c = 0; c < CLASS_BANDS.length; c++) {
    const [lo, hi] = CLASS_BANDS[c];
    if (p.rating >= lo && p.rating <= hi) { classOf[i] = c; break; }
  }
  if (classOf[i] < 0 && p.rating > CLASS_BANDS[0][1]) classOf[i] = -1;
  if (classOf[i] < 0 && p.rating < CLASS_BANDS[CLASS_BANDS.length - 1][0]) classOf[i] = CLASS_NAMES.length - 1;
}

// ------------------------------------------- last year's event, when known
const lastYear = new Map();
{
  const lyFile = path.join(root, '..', 'data', 'last-year.csv');
  if (fs.existsSync(lyFile)) {
    const normName = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .toLowerCase().replace(/[^a-z0-9]/g, '');
    for (const line of fs.readFileSync(lyFile, 'utf8').split(/\r?\n/)) {
      const t = line.trim();
      if (!t || /^name/i.test(t)) continue;
      const [name, sec, rating, pts, place] = t.split(',').map((s) => s.trim());
      if (!name) continue;
      lastYear.set(normName(name), {
        section: sec, rating: Number(rating) || null, pts: Number(pts), place: Number(place) || null,
      });
    }
  }
}
const normName = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');
const prior = players.map((p) => lastYear.get(normName(p.name)) || null);

const teamGroups = new Map();
for (const [i, name] of teamMap) {
  if (!teamGroups.has(name)) teamGroups.set(name, []);
  teamGroups.get(name).push(i);
}
const eligibleTeams = [...teamGroups.entries()].filter(([, v]) => v.length >= 2);

// 28N: two players from the same school should not be paired.
const mateKey = (a, b) => (a < b ? a * N + b : b * N + a);
const teammateSet = new Set();
for (const [, idxs] of teamGroups) {
  for (let x = 0; x < idxs.length; x++) {
    for (let y = x + 1; y < idxs.length; y++) teammateSet.add(mateKey(idxs[x], idxs[y]));
  }
}
const mates = (a, b) => teammateSet.has(mateKey(a, b));

const rating = Float64Array.from(players.map((p) => p.rating));

// How much each child can swing from tournament to tournament, and a small
// bias from the organizer's projection (a child the organizer expects to do
// better than the rating says gets a small plus).
const formSd = Float64Array.from(players, (p) => (p.unrated ? FORM_SD_UNRATED
  : Math.max(FORM_SD_MIN, FORM_SD_MAX - FORM_SD_SLOPE * p.rating)));
const trendBias = Float64Array.from(players, (p, i) => {
  if (p.unrated) return 0;
  // organizer expects more than the rating line: plus, not minus
  const base = TREND_WEIGHT * ((intercept + slope * p.proj) - p.rating);
  const ly = prior[i];
  if (!ly || !Number.isFinite(ly.pts)) return base;
  // a big rating jump since last year washes the old score out
  const jump = ly.rating ? p.rating - ly.rating : 0;
  const shrink = jump > 100 ? Math.max(0, 1 - (jump - 100) / 300) : 1;
  const trend = Math.max(-LAST_YEAR_CAP, Math.min(LAST_YEAR_CAP, (ly.pts - 3.5) * LAST_YEAR_WEIGHT));
  return base + trend * shrink;
});
const R2 = 2 * ROUNDS + 1;      // score buckets 0 .. 7 in half points
const TEAM_BUCKETS = 6 * ROUNDS + 1; // team total 0 .. 21 in half points

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// normal random number, mean 0, sd 1
function gauss(rng) {
  const u = 1 - rng(), v = rng();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// ------------------------------------------------------------------ one model
// Each run is a full simulation set. Only the base run keeps the detail that
// the app shows; the other runs only change the draw rate, to give a range.
function run({ drawBase, detail, ratingScale = 1 }) {
  const rng = mulberry32(SEED);
  // ratingScale < 1 pulls the ratings together, to test how much the model
  // depends on the rating gaps.
  const rate = Float64Array.from(rating, (r) => 1000 + ratingScale * (r - 1000));
  const scoreSum = new Float64Array(N);
  const placeSum = new Float64Array(N);
  const firstShare = new Float64Array(N);
  const top3Share = new Float64Array(N);
  const byeCount = new Int32Array(N);
  const scoreHist = new Int32Array(N * R2);
  const medalCount = new Int32Array(N);
  const classMedalCount = new Int32Array(N);
  const classWinCount = new Int32Array(N);
  const scoreMedal = new Int32Array(N * R2);
  const scoreClass = new Int32Array(N * R2);
  const meet = detail ? new Int32Array(N * N) : null;
  const pairPts = detail ? new Float64Array(N * N) : null;
  const pairRound = detail ? Array.from({ length: ROUNDS }, () => new Int32Array(N * N)) : null;
  const pairRoundWhite = detail ? Array.from({ length: ROUNDS }, () => new Int32Array(N * N)) : null;
  const scoresMatrix = detail ? new Uint8Array(DETAIL_SIMS * N) : null;
  // 2 bits for each round: 0 no game, 1 loss, 2 draw, 3 win
  const roundMatrix = detail && LIVE ? new Uint16Array(DETAIL_SIMS * N) : null;
  const teamAgg = new Map(eligibleTeams.map(([name, idxs]) =>
    [name, {
      name, n: idxs.length, sum: 0, rankSum: 0, firsts: 0, trophies: 0,
      dist: new Int32Array(TEAM_BUCKETS),
      inTop3: new Int32Array(idxs.length),
      whatIfTrophy: new Int32Array(idxs.length),
      idxs,
    }]));
  let classTiebreak = 0;
  let teamTiebreak = 0;

  const scoreBuf = new Float64Array(N);
  const form = new Float64Array(N);
  const cumul = new Float64Array(N);
  const wc = new Uint8Array(N);
  const bc = new Uint8Array(N);
  const hadBye = new Uint8Array(N);
  const pno = new Int32Array(N);
  const hist = Array.from({ length: N }, () => new Int8Array(ROUNDS).fill(-1));
  const roundRes = new Float64Array(N * ROUNDS);
  const roundOpp = new Int32Array(N * ROUNDS).fill(-1);
  const played = new Set();
  let round = 0;
  const stats = { forcedRepeats: 0, teammatePairs: 0, teamSwaps: 0, colorTriples: 0 };
  const repeatByPath = { group: 0, pending: 0, end: 0 };
  let pathTag = 'group';

  const pairKey = (a, b) => (a < b ? a * N + b : b * N + a);

  function dueColor(i) {
    if (wc[i] > bc[i]) return BLACK;
    if (bc[i] > wc[i]) return WHITE;
    for (let r = round - 2; r >= 0; r--) if (hist[i][r] !== -1) return 3 - hist[i][r];
    return 0;
  }

  function colorPriority(p, q) {
    const up = Math.abs(wc[p] - bc[p]);
    const uq = Math.abs(wc[q] - bc[q]);
    if ((up > 0) !== (uq > 0)) return up > 0 ? p : q;
    if (up !== uq) return up > uq ? p : q;
    const prev = round - 2;
    if (prev >= 0 && hist[p][prev] && hist[q][prev] && hist[p][prev] !== hist[q][prev]) {
      return hist[p][prev] === BLACK ? p : q;
    }
    for (let r = prev; r >= 0; r--) {
      const a = hist[p][r], b = hist[q][r];
      if (a === b) continue;
      if (a && b) return a === BLACK ? p : q;
      if (a) return a === BLACK ? p : q;
      return b === BLACK ? q : p;
    }
    return pno[p] <= pno[q] ? p : q;
  }

  function chooseWhite(p, q) {
    const dp = dueColor(p), dq = dueColor(q);
    let w;
    if (dp === WHITE && dq !== WHITE) w = p;
    else if (dq === WHITE && dp !== WHITE) w = q;
    else if (dp === BLACK && dq !== BLACK) w = q;
    else if (dq === BLACK && dp !== BLACK) w = p;
    else if (dp === 0 && dq === 0) w = pno[p] <= pno[q] ? p : q;
    else {
      const pr = colorPriority(p, q);
      w = dp === WHITE ? pr : (pr === p ? q : p);
    }
    const other = w === p ? q : p;
    const triple = (i, c) => (round >= 3 && hist[i][round - 2] === c && hist[i][round - 3] === c ? 1 : 0);
    const keep = triple(w, WHITE) + triple(other, BLACK);
    const flip = triple(other, WHITE) + triple(w, BLACK);
    return flip < keep ? other : w;
  }

  function play(p, q, forcedWhite) {
    const key = pairKey(p, q);
    if (played.has(key)) { stats.forcedRepeats++; repeatByPath[pathTag]++; }
    if (mates(p, q)) stats.teammatePairs++;
    played.add(key);

    const white = forcedWhite != null ? forcedWhite : chooseWhite(p, q);
    const black = white === p ? q : p;
    wc[white]++; bc[black]++;
    hist[white][round - 1] = WHITE;
    hist[black][round - 1] = BLACK;
    for (const i of [white, black]) {
      const c = i === white ? WHITE : BLACK;
      if (round >= 3 && hist[i][round - 2] === c && hist[i][round - 3] === c) stats.colorTriples++;
    }

    // one game: each child plays with the form of this week plus a game swing
    const d = (rate[q] + form[q] + (GAME_SD ? gauss(rng) * GAME_SD : 0))
      - (rate[p] + form[p] + (GAME_SD ? gauss(rng) * GAME_SD : 0));
    const E = 1 / (1 + Math.pow(10, d / 400));
    // draws are more common at higher ratings
    const avgR = (rate[p] + rate[q]) / 2;
    const draw = Math.min(0.9, drawBase * (0.5 + 0.5 * Math.min(1, avgR / 2000))
      * Math.exp(-Math.abs(d) / DRAW_DECAY));
    const pw = Math.max(0, E - draw / 2);
    const pd = Math.min(draw, 1 - pw);
    const u = rng();
    const res = u < pw ? 1 : (u < pw + pd ? 0.5 : 0);

    scoreBuf[p] += res;
    scoreBuf[q] += 1 - res;
    roundRes[p * ROUNDS + round - 1] = res;
    roundRes[q * ROUNDS + round - 1] = 1 - res;
    roundOpp[p * ROUNDS + round - 1] = q;
    roundOpp[q * ROUNDS + round - 1] = p;

    if (detail) {
      meet[key]++;
      pairPts[key] += p < q ? res : 1 - res;
      pairRound[round - 1][key]++;
      if (white === (p < q ? p : q)) pairRoundWhite[round - 1][key]++;
    }
  }

  function pairQuality(a, b) {
    const w = chooseWhite(a, b);
    const bl = w === a ? b : a;
    const triple = (i, c) => (round >= 3 && hist[i][round - 2] === c && hist[i][round - 3] === c ? 1 : 0);
    let q = 10 * (triple(w, WHITE) + triple(bl, BLACK));
    const dw = dueColor(a), db = dueColor(b);
    if (dw && (dw === WHITE) !== (w === a)) q++;
    if (db && (db === WHITE) !== (w === b)) q++;
    return q;
  }

  function colorSwaps(pairs) {
    for (let pass = 0; pass < 4; pass++) {
      let bestGain = 0, bi = -1, bj = -1;
      for (let i = 0; i < pairs.length; i++) {
        for (let j = i + 1; j < pairs.length && j <= i + 1; j++) {
          const [u1, v1] = pairs[i];
          const [u2, v2] = pairs[j];
          const limit = pairs.length < 12 ? 200 : 80;
          if (Math.abs(rate[v1] - rate[v2]) > limit) continue;
          if (played.has(pairKey(u1, v2)) || played.has(pairKey(u2, v1))) continue;
          if (mates(u1, v2) || mates(u2, v1)) continue; // 28N
          const gain = pairQuality(u1, v1) + pairQuality(u2, v2)
            - pairQuality(u1, v2) - pairQuality(u2, v1);
          if (gain > bestGain) { bestGain = gain; bi = i; bj = j; }
        }
      }
      if (bi < 0) break;
      const t = pairs[bi][1];
      pairs[bi][1] = pairs[bj][1];
      pairs[bj][1] = t;
    }
    return pairs;
  }

  // Swap partners between two boards of the same round when that removes a
  // teammate pair. Each board must stay a fresh pair (no repeat game).
  function repairMates(list) {
    for (let pass = 0; pass < 6; pass++) {
      let changed = false;
      for (let i = 0; i < list.length; i++) {
        const [a, b] = list[i];
        if (!mates(a, b)) continue;
        for (let j = 0; j < list.length; j++) {
          if (j === i) continue;
          const [c, d] = list[j];
          if (!mates(a, d) && !mates(c, b)
            && !played.has(pairKey(a, d)) && !played.has(pairKey(c, b))) {
            list[i][0] = a; list[i][1] = d; list[j][0] = c; list[j][1] = b;
            changed = true; break;
          }
          if (!mates(a, c) && !mates(d, b)
            && !played.has(pairKey(a, c)) && !played.has(pairKey(d, b))) {
            list[i][0] = a; list[i][1] = c; list[j][0] = d; list[j][1] = b;
            changed = true; break;
          }
        }
      }
      if (!changed) break;
    }
    return list;
  }

  function halfMatching(members, avoidTeam = false) {
    const h = members.length / 2;
    const upper = members.slice(0, h);
    const lower = members.slice(h);
    const used = new Uint8Array(h);
    const pairs = [];
    let budget = 20000;
    function dfs(i) {
      if (i === h) return true;
      if (--budget < 0) return false;
      const u = upper[i];
      const cands = [];
      for (let j = 0; j < h; j++) if (!used[j]) cands.push(j);
      cands.sort((a, b) => Math.abs(a - i) - Math.abs(b - i) || a - b);
      for (const j of cands) {
        const v = lower[j];
        if (played.has(pairKey(u, v))) continue;
        if (avoidTeam && mates(u, v)) continue; // 28N
        used[j] = 1; pairs.push([u, v]);
        if (dfs(i + 1)) return true;
        used[j] = 0; pairs.pop();
      }
      return false;
    }
    return dfs(0) ? pairs.slice() : null;
  }

  function fullMatching(members, avoidTeam = false) {
    const pool = members.slice();
    const out = [];
    let budget = 30000;
    function dfs() {
      if (pool.length === 0) return true;
      if (--budget < 0) return false;
      const a = pool.shift();
      for (let k = 0; k < pool.length; k++) {
        if (played.has(pairKey(a, pool[k]))) continue;
        if (avoidTeam && mates(a, pool[k])) continue; // 28N
        const b = pool.splice(k, 1)[0];
        out.push([a, b]);
        if (dfs()) return true;
        out.pop();
        pool.splice(k, 0, b);
      }
      pool.unshift(a);
      return false;
    }
    return dfs() ? out.slice() : null;
  }

  // Teammates never pair when any other choice exists.
  function anyMatching(members) {
    const pool = members.slice();
    const pairs = [];
    while (pool.length > 1) {
      const a = pool.shift();
      let pick = -1;
      for (let k = 0; k < pool.length && pick < 0; k++) {
        if (mates(a, pool[k])) continue;
        if (!played.has(pairKey(a, pool[k]))) pick = k;
      }
      if (pick < 0) {
        for (let k = 0; k < pool.length && pick < 0; k++) if (!mates(a, pool[k])) pick = k;
      }
      if (pick < 0) {
        for (let k = 0; k < pool.length && pick < 0; k++) if (!played.has(pairKey(a, pool[k]))) pick = k;
      }
      if (pick < 0) pick = 0;
      pairs.push([a, pool.splice(pick, 1)[0]]);
    }
    return pairs;
  }

  function pairGroup(members) {
    if (members.length < 2) return [];
    const pairs = halfMatching(members, true) || fullMatching(members, true)
      || anyMatching(members);
    return colorSwaps(pairs);
  }

  // --------------------------------------------------------------- main loop
  for (let sim = 0; sim < SIMS; sim++) {
    scoreBuf.fill(0); cumul.fill(0); wc.fill(0); bc.fill(0); hadBye.fill(0); played.clear();
    roundRes.fill(-1); roundOpp.fill(-1);

    // this week's form for every child: a good week or a bad week, not the mean case
    for (let i = 0; i < N; i++) {
      let f = trendBias[i] + gauss(rng) * formSd[i];
      const u = rng();
      if (u < WEEK_SHOCK_P) f -= WEEK_SHOCK_Z * formSd[i];
      else if (u > 1 - WEEK_SHOCK_P) f += WEEK_SHOCK_Z * formSd[i];
      form[i] = f;
    }
    for (let i = 0; i < N; i++) hist[i].fill(-1);

    // 28A: pairing numbers. Rated players by rating, unrated at the bottom in random order.
    const ratedIdx = [];
    const unratedIdx = [];
    for (let i = 0; i < N; i++) (players[i].unrated ? unratedIdx : ratedIdx).push(i);
    ratedIdx.sort((a, b) => rate[b] - rate[a] || a - b);
    for (let k = unratedIdx.length - 1; k > 0; k--) {
      const j = Math.floor(rng() * (k + 1));
      [unratedIdx[k], unratedIdx[j]] = [unratedIdx[j], unratedIdx[k]];
    }
    const rankOrder = ratedIdx.concat(unratedIdx);
    for (let k = 0; k < N; k++) pno[rankOrder[k]] = k;

    for (round = 1; round <= ROUNDS; round++) {
      const avail = [];
      for (let i = 0; i < N; i++) {
        const p = players[i];
        if (p.halfByeRounds.length ? p.halfByeRounds.includes(round)
          : p.halfByes > 0 && round > ROUNDS - p.halfByes) {
          scoreBuf[i] += HALF_BYE_POINTS; byeCount[i]++; continue;
        }
        if (p.zeroRounds.includes(round)) { byeCount[i]++; continue; }
        avail.push(i);
      }

      if (avail.length % 2 === 1) {
        const ok = avail.filter((i) => !hadBye[i] && !players[i].unrated && players[i].halfByes === 0);
        const pool = ok.length ? ok : avail.filter((i) => !hadBye[i]);
        pool.sort((a, b) => scoreBuf[a] - scoreBuf[b] || pno[b] - pno[a]);
        const b = pool[0] != null ? pool[0] : avail[avail.length - 1];
        scoreBuf[b] += BYE_POINTS; hadBye[b] = 1; byeCount[b]++; roundRes[b * ROUNDS + round - 1] = BYE_POINTS;
        avail.splice(avail.indexOf(b), 1);
      }

      if (round === 1 && ACCELERATED) {
        avail.sort((a, b) => pno[a] - pno[b]);
        const start = rng() < 0.5 ? 0 : 1;
        const half = avail.length / 2;
        for (const seg of [avail.slice(0, half), avail.slice(half)]) {
          const h = seg.length / 2;
          for (let b = 0; b < h; b++) play(seg[b], seg[h + b], (b + start) % 2 === 0 ? seg[b] : seg[h + b]);
        }
      } else if (round === 1) {
        avail.sort((a, b) => pno[a] - pno[b]);
        const half = avail.length / 2;
        const start = rng() < 0.5 ? 0 : 1;
        const ups = avail.slice(0, half);
        const lows = avail.slice(half);
        for (let b = 0; b < half; b++) {
          if (!mates(ups[b], lows[b])) continue;
          let best = -1;
          for (let d = 1; d < half && best < 0; d++) {
            for (const b2 of [b + d, b - d]) {
              if (b2 < 0 || b2 >= half) continue;
              if (!mates(ups[b], lows[b2]) && !mates(ups[b2], lows[b])) { best = b2; break; }
            }
          }
          if (best >= 0) {
            const t = lows[b]; lows[b] = lows[best]; lows[best] = t;
            stats.teamSwaps++;
          }
        }
        for (let b = 0; b < half; b++) play(ups[b], lows[b], (b + start) % 2 === 0 ? ups[b] : lows[b]);
      } else {
                  const groups = new Map();
          const cut = Math.floor(N / 2);
          for (const i of avail) {
            const h = ACCELERATED && round === 2 && pno[i] >= cut ? 1 : 0;
            const k = h * 1000 + Math.round(scoreBuf[i] * 2);
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(i);
          }
        const keys = [...groups.keys()].sort((a, b) => b - a);
        let pending = [];
        const roundPairs = [];
        for (const k of keys) {
          let members = groups.get(k).sort((a, b) => pno[a] - pno[b]);
          for (const p of [...pending]) {
            const q = members.find((m) => !played.has(pairKey(p, m)) && !mates(p, m));
            if (q != null) {
              roundPairs.push([p, q, 'pending']);
              members = members.filter((m) => m !== q);
              pending = pending.filter((x) => x !== p);
            }
          }
          const dropLowest = () => {
            let idx = members.length - 1;
            while (idx > 0 && players[members[idx]].unrated) idx--;
            pending.push(members.splice(idx, 1)[0]);
          };

          let pairs = [];
          while (members.length > 1) {
            if (members.length % 2 === 1) { dropLowest(); continue; }
            const m = halfMatching(members, true) || fullMatching(members, true);
            if (m) { pairs = colorSwaps(m); break; }
            dropLowest();
          }
          if (members.length === 1) dropLowest();
          for (const [a, b] of pairs) roundPairs.push([a, b, 'group']);
        }
        if (pending.length > 1) {
          for (const [a, b] of pairGroup(pending)) roundPairs.push([a, b, 'end']);
        }
        repairMates(roundPairs);
        for (const [a, b, tag] of roundPairs) { pathTag = tag; play(a, b, null); }
        pathTag = 'group';
      }

      for (let i = 0; i < N; i++) cumul[i] += scoreBuf[i];
    }

    // standings on score, then rating (29A); ties share the place
    const order = Array.from({ length: N }, (_, i) => i)
      .sort((a, b) => scoreBuf[b] - scoreBuf[a] || pno[a] - pno[b]);
    let pos = 0;
    while (pos < N) {
      let end = pos;
      const s = scoreBuf[order[pos]];
      while (end + 1 < N && scoreBuf[order[end + 1]] === s) end++;
      const k = end - pos + 1;
      for (let j = pos; j <= end; j++) {
        const i = order[j];
        placeSum[i] += pos + 1 + (k - 1) / 2;
        if (pos === 0) firstShare[i] += 1 / k;
        if (pos < 3) top3Share[i] += Math.min(k, 3 - pos) / k;
      }
      pos = end + 1;
    }

    for (let i = 0; i < N; i++) {
      const pts = scoreBuf[i];
      scoreSum[i] += pts;
      scoreHist[i * R2 + Math.round(pts * 2)]++;
      if (detail && sim < DETAIL_SIMS) scoresMatrix[sim * N + i] = Math.round(pts * 2);
    }

    if (roundMatrix && sim < DETAIL_SIMS) {
      for (let i = 0; i < N; i++) {
        let v = 0;
        for (let r = 0; r < ROUNDS; r++) {
          const res = roundRes[i * ROUNDS + r];
          const code = res < 0 ? 0 : res === 0 ? 1 : res === 0.5 ? 2 : 3;
          v |= code << (2 * r);
        }
        roundMatrix[sim * N + i] = v;
      }
    }

    // ------------------------------------------------------- tiebreak values
    // Modified Median: opponents' scores, drop the lowest (and the highest when
    // the player scores 50% or more). Solkoff: all opponents' scores. Cumulative:
    // the running total after each round. A bye counts as no opponent.
    const mm = new Float64Array(N);
    const solk = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      const list = [];
      for (let r = 0; r < ROUNDS; r++) {
        const o = roundOpp[i * ROUNDS + r];
        if (o < 0) continue;
        const s = scoreBuf[o];
        list.push(s);
        solk[i] += s;
      }
      list.sort((a, b) => a - b);
      let sum = 0;
      for (let k = 0; k < list.length; k++) sum += list[k];
      if (list.length >= 2) {
        sum -= list[0];
        if (scoreBuf[i] >= ROUNDS / 2 && list.length >= 3) sum -= list[list.length - 1];
      }
      mm[i] = sum;
    }

    const rand = new Float64Array(N);
    for (let i = 0; i < N; i++) rand[i] = rng();
    const prizeOrder = Array.from({ length: N }, (_, i) => i)
      .sort((a, b) => scoreBuf[b] - scoreBuf[a] || mm[b] - mm[a] || solk[b] - solk[a]
        || cumul[b] - cumul[a] || rand[a] - rand[b]);
    // head-to-head: if exactly two players are still equal, the game between them counts
    for (let k = 0; k < N;) {
      let e = k;
      while (e + 1 < N && scoreBuf[prizeOrder[e + 1]] === scoreBuf[prizeOrder[k]]
        && mm[prizeOrder[e + 1]] === mm[prizeOrder[k]]
        && solk[prizeOrder[e + 1]] === solk[prizeOrder[k]]
        && cumul[prizeOrder[e + 1]] === cumul[prizeOrder[k]]) e++;
      if (e === k + 1) {
        const a = prizeOrder[k], b = prizeOrder[e];
        for (let r = 0; r < ROUNDS; r++) {
          if (roundOpp[a * ROUNDS + r] === b) {
            const ra = roundRes[a * ROUNDS + r];
            if (ra < 0.5) { prizeOrder[k] = b; prizeOrder[e] = a; }
            break;
          }
        }
      }
      k = e + 1;
    }
    const placeOf = new Int32Array(N);
    for (let k = 0; k < N; k++) placeOf[prizeOrder[k]] = k + 1;

    // medals: top 25, all players tied for 25th included
    const cutScore = scoreBuf[prizeOrder[MEDAL_PLACES - 1]];
    for (let i = 0; i < N; i++) {
      if (scoreBuf[i] >= cutScore) {
        medalCount[i]++;
        if (detail) scoreMedal[i * R2 + Math.round(scoreBuf[i] * 2)]++;
      }
    }

    // class medals: top three in each class, on tiebreak
    for (let c = 0; c < CLASS_NAMES.length; c++) {
      let taken = 0;
      let thirdScore = null, fourthScore = null;
      for (const i of prizeOrder) {
        if (classOf[i] !== c) continue;
        if (taken < 3) {
          classMedalCount[i]++;
          if (taken === 0) classWinCount[i]++;
          if (taken === 2) thirdScore = scoreBuf[i];
          if (detail) scoreClass[i * R2 + Math.round(scoreBuf[i] * 2)]++;
        } else if (taken === 3) fourthScore = scoreBuf[i];
        if (++taken >= 4) break;
      }
      if (taken > 3 && thirdScore === fourthScore) classTiebreak++;
    }

    // team prizes: best three scores, then the USCF team tiebreak
    // (sum of the three players' Modified Median)
    const standings = [];
    for (const [name, idxs] of eligibleTeams) {
      const best = idxs.map((i) => [scoreBuf[i], mm[i], solk[i], placeOf[i], i])
        .sort((a, b) => b[0] - a[0] || a[3] - b[3]).slice(0, 3);
      // team tiebreaks, as the official team standings show them: Modified Median,
      // then Solkoff, then the sum of the three players' scores
      let total = 0, tb = 0, tb2 = 0;
      for (const [s, m, so] of best) { total += s; tb += m; tb2 += so; }
      standings.push({ name, total, tb, tb2, r: rng(), best });
    }
    standings.sort((a, b) => b.total - a.total || b.tb - a.tb || b.tb2 - a.tb2 || a.r - b.r);
    if (standings.length > TEAM_TROPHIES && standings[TEAM_TROPHIES - 1].total === standings[TEAM_TROPHIES].total) {
      teamTiebreak++;
    }
    const cutTotal = standings.length >= TEAM_TROPHIES ? standings[TEAM_TROPHIES - 1].total : -1;

    for (let k = 0; k < standings.length; k++) {
      const s = standings[k];
      const agg = teamAgg.get(s.name);
      agg.sum += s.total;
      agg.rankSum += k + 1;
      if (k === 0) agg.firsts++;
      if (k < TEAM_TROPHIES) agg.trophies++;
      agg.dist[Math.round(s.total * 2)]++;
      for (const [, , , , i] of s.best) agg.inTop3[agg.idxs.indexOf(i)]++;
      // what if this player scores nothing (withdraws or misses every round)?
      for (let m = 0; m < agg.idxs.length; m++) {
        const i = agg.idxs[m];
        const vals = agg.idxs.map((x) => (x === i ? 0 : scoreBuf[x])).sort((a, b) => b - a);
        let total = 0;
        for (let q = 0; q < Math.min(3, vals.length); q++) total += vals[q];
        if (total >= cutTotal) agg.whatIfTrophy[m]++;
      }
    }
  }

  return { scoreSum, placeSum, firstShare, top3Share, byeCount, scoreHist, medalCount, classMedalCount, classWinCount, scoreMedal, scoreClass, meet, pairPts, pairRound, pairRoundWhite, scoresMatrix, roundMatrix, teamAgg, classTiebreak, teamTiebreak, stats };
}

// ---------------------------------------------------------------- run models
const base = run({ drawBase: DRAW_BASE, detail: true });
const altRuns = [
  { label: 'draw 10%', agg: run({ drawBase: 0.10, detail: false }) },
  { label: 'draw 22%', agg: run({ drawBase: 0.22, detail: false }) },
  { label: 'ratings pulled together', agg: run({ drawBase: DRAW_BASE, detail: false, ratingScale: 0.7 }) },
];

// ------------------------------------------------------------ per-player data
const N2 = N * N;
const oppStats = Array.from({ length: N }, () => []);
for (let a = 0; a < N; a++) {
  for (let b = a + 1; b < N; b++) {
    const key = a * N + b;
    const count = base.meet[key];
    if (!count) continue;
    if (count < 2) continue; // under 0.2%: leave it out to keep the file small
    const pts = base.pairPts[key];
    let bestRound = 0, bestCount = -1;
    for (let r = 0; r < ROUNDS; r++) {
      const c = base.pairRound[r][key];
      if (c > bestCount) { bestCount = c; bestRound = r + 1; }
    }
    oppStats[a].push({ i: b, n: count, exp: pts / count, round: bestRound });
    oppStats[b].push({ i: a, n: count, exp: 1 - pts / count, round: bestRound });
  }
}


const outPlayers = players.map((p, i) => {
  const dist = Array.from({ length: R2 }, (_, k) => base.scoreHist[i * R2 + k]);
  let modeIdx = 0;
  for (let k = 1; k < R2; k++) if (dist[k] > dist[modeIdx]) modeIdx = k;
  const opps = oppStats[i]
    .slice()
    .sort((a, b) => b.n - a.n || a.i - b.i)
    .slice(0, TOP_OPPONENTS)
    .map((o) => ({ i: o.i, p: o.n / SIMS, e: +o.exp.toFixed(4), r: o.round }));
  const roundsList = Array.from({ length: ROUNDS }, (_, r) => oppStats[i]
    .filter((o) => base.pairRound[r][i < o.i ? i * N + o.i : o.i * N + i] > 0)
    .map((o) => {
      const key = i < o.i ? i * N + o.i : o.i * N + i;
      const n = base.pairRound[r][key];
      const whiteLow = base.pairRoundWhite[r][key];
      const whiteMe = i < o.i ? whiteLow : n - whiteLow;
      return { i: o.i, p: n / SIMS, e: +(i < o.i ? o.exp : 1 - o.exp).toFixed(4), c: +(whiteMe / n).toFixed(3) };
    })
    .sort((a, b) => b.p - a.p || a.i - b.i)
    .slice(0, TOP_PER_ROUND));

  const need = Array.from({ length: R2 }, (_, k) => {
    const all = dist[k];
    return all ? +(base.scoreMedal[i * R2 + k] / all).toFixed(4) : null;
  });
  const needClass = Array.from({ length: R2 }, (_, k) => {
    const all = dist[k];
    return all ? +(base.scoreClass[i * R2 + k] / all).toFixed(4) : null;
  });

  return {
    i,
    name: p.name,
    team: teamMap.get(i) || null,
    rating: p.rating,
    estimated: p.unrated,
    uscf: p.uscf,
    proj: p.proj,
    halfByes: p.halfByes,
    halfByeRounds: p.halfByeRounds,
    zeroRounds: p.zeroRounds,
    avg: +(base.scoreSum[i] / SIMS).toFixed(3),
    sd: +Math.sqrt(dist.reduce((a, c, k) => a + (c / SIMS) * (k / 2 - base.scoreSum[i] / SIMS) ** 2, 0)).toFixed(2),
    mode: modeIdx / 2,
    dist,
    avgPlace: +(base.placeSum[i] / SIMS).toFixed(2),
    pFirst: +(base.firstShare[i] / SIMS).toFixed(4),
    pTop3: +(base.top3Share[i] / SIMS).toFixed(4),
    avgByes: +(base.byeCount[i] / SIMS).toFixed(2),
    lastYear: prior[i],
    pClass: +(base.classMedalCount[i] / SIMS).toFixed(4),
    pClassWin: +(base.classWinCount[i] / SIMS).toFixed(4),
    pMedal: +(base.medalCount[i] / SIMS).toFixed(4),
    class: classOf[i] >= 0 ? CLASS_NAMES[classOf[i]] : null,
    need,
    needClass,
    alt: altRuns.map((a) => +(a.agg.scoreSum[i] / SIMS).toFixed(3)),
    altP: altRuns.map((a) => +(a.agg.medalCount[i] / SIMS).toFixed(4)),
    opps,
    rounds: roundsList,
  };
});

const teamPrizes = [...base.teamAgg.values()]
  .map((a) => ({
    name: a.name,
    n: a.n,
    avg: +(a.sum / SIMS).toFixed(3),
    avgRank: +(a.rankSum / SIMS).toFixed(2),
    pFirst: +(a.firsts / SIMS).toFixed(4),
    pTrophy: +(a.trophies / SIMS).toFixed(4),
    dist: Array.from(a.dist),
    members: a.idxs.map((i, m) => ({
      i,
      inTop3: +(a.inTop3[m] / SIMS).toFixed(4),
      without: +(a.whatIfTrophy[m] / SIMS).toFixed(4),
    })),
    altAvg: altRuns.map((run2) => {
      const t = run2.agg.teamAgg.get(a.name);
      return +(t.sum / SIMS).toFixed(3);
    }),
    altTrophy: altRuns.map((run2) => {
      const t = run2.agg.teamAgg.get(a.name);
      return +(t.trophies / SIMS).toFixed(4);
    }),
  }))
  .sort((a, b) => b.avg - a.avg);

const payload = {
  meta: {
    section,
    rounds: ROUNDS,
    sims: SIMS,
    detailSims: base.scoresMatrix ? DETAIL_SIMS : 0,
    // the opponent tables in this build count every run
    detailRuns: base.meet ? SIMS : 0,
    players: N,
    seed: SEED,
    pairing: 'USCF 7th edition, chapter 2 (28J, 28N, 29C1, 29D1, 29E)',
    tiebreaks: 'Modified Median, Solkoff, cumulative, head-to-head, then random',
    teammatePairs: base.stats.teammatePairs,
    teamSwaps: base.stats.teamSwaps,
    byePoints: BYE_POINTS,
    halfByePoints: HALF_BYE_POINTS,
    drawBase: DRAW_BASE,
    drawDecay: DRAW_DECAY,
    drawRange: altRuns.map((a) => a.label),
    variance: { gameSd: GAME_SD, formSd: { under800: Math.max(FORM_SD_MIN, FORM_SD_MAX - FORM_SD_SLOPE * 800), mid: Math.max(FORM_SD_MIN, FORM_SD_MAX - FORM_SD_SLOPE * 1000), high: Math.max(FORM_SD_MIN, FORM_SD_MAX - FORM_SD_SLOPE * 1400), unrated: FORM_SD_UNRATED }, weekShockP: WEEK_SHOCK_P, weekShockZ: WEEK_SHOCK_Z, trendWeight: TREND_WEIGHT },
    fit: { intercept: +intercept.toFixed(1), slope: +slope.toFixed(1) },
    teams: teamMap.size,
    live: !!base.roundMatrix,
    generated: new Date().toISOString(),
    scoreBuckets: R2,
    classTiebreak: +(base.classTiebreak / (SIMS * CLASS_NAMES.length)).toFixed(3),
    teamTiebreak: +(base.teamTiebreak / SIMS).toFixed(3),
  },
  prizes: { medalPlaces: MEDAL_PLACES, teamTrophies: TEAM_TROPHIES, classes: CLASS_NAMES },
  players: outPlayers,
  teamPrizes,
  scoresB64: Buffer.from(base.scoresMatrix).toString('base64'),
  roundsB64: base.roundMatrix
    ? Buffer.from(new Uint8Array(base.roundMatrix.buffer)).toString('base64')
    : null,
};

fs.writeFileSync(outPath, JSON.stringify(payload));

// ------------------------------------------------------------------- console
const top = [...outPlayers].sort((a, b) => b.avg - a.avg).slice(0, 5);
console.log('top expected scores:');
for (const p of top) console.log(`  ${p.avg.toFixed(2)}  ${p.name} (${p.rating})  P1st ${(p.pFirst * 100).toFixed(1)}%`);
const medalSum = outPlayers.reduce((a, p) => a + p.pMedal, 0);
const classSum = outPlayers.reduce((a, p) => a + p.pClass, 0);
const trophySum = teamPrizes.reduce((a, t) => a + t.pTrophy, 0);
const scoreSum = outPlayers.reduce((a, p) => a + p.avg, 0);
console.log(`score check: sum of expected points ${scoreSum.toFixed(1)} (${N * ROUNDS / 2} plus byes)`);
let sdSum = 0, peakSum = 0, sevens = 0, lows = 0;
for (const p of outPlayers) {
  const dist = p.dist.map((c) => c / SIMS);
  const mean = dist.reduce((a, c, k) => a + c * k / 2, 0);
  sdSum += Math.sqrt(dist.reduce((a, c, k) => a + c * (k / 2 - mean) ** 2, 0));
  peakSum += Math.max(...dist);
  if (dist[R2 - 1] > 0.001) sevens++;
  if (dist[0] + dist[1] > 0.001) lows++;
}
console.log(`spread: mean score sd ${(sdSum / N).toFixed(2)} points, mean peak chance ${(peakSum / N * 100).toFixed(1)}%, players who can reach 7.0: ${sevens}, who can finish at 0.5 or less: ${lows}`);
console.log(`prize checks: medal places ${medalSum.toFixed(1)} (about ${MEDAL_PLACES}), class medals ${classSum.toFixed(1)} (12), team trophies ${trophySum.toFixed(1)} (10)`);
console.log(`tiebreak decided: class medals ${(base.classTiebreak / (SIMS * 4) * 100).toFixed(1)}% of class races, team trophies ${(base.teamTiebreak / SIMS * 100).toFixed(1)}% of events`);
console.log(`pairing: repeats ${base.stats.forcedRepeats}, teammate pairs ${base.stats.teammatePairs}, three colors in a row ${base.stats.colorTriples}`);
const pairCount = oppStats.reduce((a, l) => a + l.length, 0) / 2;
console.log(`opponent pairs stored: ${pairCount}, alt runs: ${altRuns.map((a) => a.label).join(', ')}`);
console.log(`data.json: ${(fs.statSync(outPath).size / 1024 / 1024).toFixed(2)} MB (${outPath})`);
