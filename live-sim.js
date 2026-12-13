// live-sim.js — re-simulate the rest of the event from the real standings.
// The same model as sim/simulate.mjs (Elot + form + USCF pairing), but it starts
// from the games that are already played instead of round 1.
(function () {
  'use strict';

  const ROUNDS = 7;
  const WHITE = 1;
  const BLACK = 2;
  const DRAW_BASE = 0.15;
  const DRAW_DECAY = 200;
  // The Elo logistic already has the game noise. The second game swing and the
  // weekly shock are removed (same model as the offline engine).
  const GAME_SD = 0;
  const WEEK_SHOCK_P = 0;
  const WEEK_SHOCK_Z = 0;
  const R2 = 2 * ROUNDS + 1;

  function mulberry32(a) {
    return function () {
      a |= 0; a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function gauss(rng) {
    const u = 1 - rng(), v = rng();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  const empty = (n) => new Float64Array(n);

  // cfg: n, rating, pno, formSd, trendBias, mates(a,b), halfByes, zeroRounds,
  //      out, hadBye0, score0, wc0, bc0, hist0, played0, classOf, nClass,
  //      teams [{idxs}], medalPlaces, teamTrophies, fromRound
  function simulate(cfg, opts) {
    const n = cfg.n;
    const runs = Math.max(1, opts.runs | 0);
    const seed = (opts.seed >>> 0) || 1;
    const from = cfg.fromRound;
    const rating = cfg.rating, pno = cfg.pno, mates = cfg.mates;
    const halfByes = cfg.halfByes, halfByeRounds = cfg.halfByeRounds, zeroRounds = cfg.zeroRounds, out = cfg.out;
    const classOf = cfg.classOf, nClass = cfg.nClass || 0;
    const teams = cfg.teams;
    const medalPlaces = Math.min(cfg.medalPlaces, n);
    const teamTrophies = cfg.teamTrophies;

    const sum = empty(n), dist = empty(n * R2);
    const medal = empty(n), clsMedal = empty(n), clsWin = empty(n);
    const first = empty(n), top3 = empty(n), place = empty(n);
    const winScore = empty(R2), cutScore = empty(R2);
    const nextPts = empty(n), nextW = empty(n), nextD = empty(n), nextL = empty(n);
    const nextOpp = Array.from({ length: n }, () => new Map());
    const teamSum = empty(teams.length), teamTrophy = empty(teams.length);
    const teamFirst = empty(teams.length), teamRank = empty(teams.length);

    // per-run working state
    const score = empty(n), wc = new Uint8Array(n), bc = new Uint8Array(n);
    const hist = new Int8Array(n * ROUNDS), form = empty(n);
    const res = empty(n * ROUNDS);
    const opp = new Int32Array(n * ROUNDS);
    let played = new Set();
    let round = from;

    const pairKey = (a, b) => (a < b ? a * n + b : b * n + a);

    function dueColor(i) {
      if (wc[i] > bc[i]) return BLACK;
      if (bc[i] > wc[i]) return WHITE;
      for (let r = round - 2; r >= 0; r--) if (hist[i * ROUNDS + r] !== -1) return 3 - hist[i * ROUNDS + r];
      return 0;
    }

    function colorPriority(p, q) {
      const up = Math.abs(wc[p] - bc[p]);
      const uq = Math.abs(wc[q] - bc[q]);
      if ((up > 0) !== (uq > 0)) return up > 0 ? p : q;
      if (up !== uq) return up > uq ? p : q;
      const prev = round - 2;
      if (prev >= 0 && hist[p * ROUNDS + prev] && hist[q * ROUNDS + prev]
        && hist[p * ROUNDS + prev] !== hist[q * ROUNDS + prev]) {
        return hist[p * ROUNDS + prev] === BLACK ? p : q;
      }
      for (let r = prev; r >= 0; r--) {
        const a = hist[p * ROUNDS + r], b = hist[q * ROUNDS + r];
        if (a === b) continue;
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
      const triple = (i, c) => (round >= 3 && hist[i * ROUNDS + round - 2] === c && hist[i * ROUNDS + round - 3] === c ? 1 : 0);
      const keep = triple(w, WHITE) + triple(other, BLACK);
      const flip = triple(other, WHITE) + triple(w, BLACK);
      return flip < keep ? other : w;
    }

    // A forfeit is decided with no game: the winner takes the point, the loser
    // takes none, and neither player gets a color or a played pair. For
    // tiebreaks it counts like a draw with a virtual opponent worth 0.5.
    function forfeit(p, q) {
      const fi = round - 1;
      score[p] += 1;
      res[p * ROUNDS + fi] = 1;
      res[q * ROUNDS + fi] = 0;
      opp[p * ROUNDS + fi] = n;
      opp[q * ROUNDS + fi] = n;
      if (round === from) {
        nextPts[p] += 1;
        nextW[p]++;
        nextL[q]++;
      }
    }

    let matePairs = 0;
    const mateRounds = new Int32Array(ROUNDS + 1);

    function play(p, q, forcedWhite, rng) {
      if (mates(p, q)) { matePairs++; mateRounds[round]++; }
      played.add(pairKey(p, q));
      const white = forcedWhite != null ? forcedWhite : chooseWhite(p, q);
      const black = white === p ? q : p;
      wc[white]++; bc[black]++;
      hist[white * ROUNDS + round - 1] = WHITE;
      hist[black * ROUNDS + round - 1] = BLACK;

      const d = (rating[q] + form[q] + (GAME_SD ? gauss(rng) * GAME_SD : 0))
        - (rating[p] + form[p] + (GAME_SD ? gauss(rng) * GAME_SD : 0));
      const E = 1 / (1 + Math.pow(10, d / 400));
      // draws are more common at higher ratings
      const avgR = (rating[p] + rating[q]) / 2;
      const draw = Math.min(0.9, DRAW_BASE * (0.5 + 0.5 * Math.min(1, avgR / 2000))
        * Math.exp(-Math.abs(d) / DRAW_DECAY));
      const pw = Math.max(0, E - draw / 2);
      const pd = Math.min(draw, 1 - pw);
      const u = rng();
      const r = u < pw ? 1 : (u < pw + pd ? 0.5 : 0);

      score[p] += r;
      score[q] += 1 - r;
      res[p * ROUNDS + round - 1] = r;
      res[q * ROUNDS + round - 1] = 1 - r;
      opp[p * ROUNDS + round - 1] = q;
      opp[q * ROUNDS + round - 1] = p;

      if (round === from) {
        nextPts[p] += r; nextPts[q] += 1 - r;
        if (r === 1) { nextW[p]++; nextL[q]++; } else if (r === 0) { nextW[q]++; nextL[p]++; } else { nextD[p]++; nextD[q]++; }
        const mp = nextOpp[p].get(q) || { c: 0, e: 0 };
        mp.c++; mp.e += r; nextOpp[p].set(q, mp);
        const mq = nextOpp[q].get(p) || { c: 0, e: 0 };
        mq.c++; mq.e += 1 - r; nextOpp[q].set(p, mq);
      }
    }

    function pairQuality(a, b) {
      const w = chooseWhite(a, b);
      const bl = w === a ? b : a;
      const triple = (i, c) => (round >= 3 && hist[i * ROUNDS + round - 2] === c && hist[i * ROUNDS + round - 3] === c ? 1 : 0);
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
            if (Math.abs(rating[v1] - rating[v2]) > limit) continue;
            if (played.has(pairKey(u1, v2)) || played.has(pairKey(u2, v1))) continue;
            if (mates(u1, v2) || mates(u2, v1)) continue;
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

    function halfMatching(members, avoidTeam) {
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
          if (avoidTeam && mates(u, v)) continue;
          used[j] = 1; pairs.push([u, v]);
          if (dfs(i + 1)) return true;
          used[j] = 0; pairs.pop();
        }
        return false;
      }
      return dfs(0) ? pairs.slice() : null;
    }

    function fullMatching(members, avoidTeam) {
      const pool = members.slice();
      const outP = [];
      let budget = 30000;
      function dfs() {
        if (pool.length === 0) return true;
        if (--budget < 0) return false;
        const a = pool.shift();
        for (let k = 0; k < pool.length; k++) {
          if (played.has(pairKey(a, pool[k]))) continue;
          if (avoidTeam && mates(a, pool[k])) continue;
          const b = pool.splice(k, 1)[0];
          outP.push([a, b]);
          if (dfs()) return true;
          outP.pop();
          pool.splice(k, 0, b);
        }
        pool.unshift(a);
        return false;
      }
      return dfs() ? outP.slice() : null;
    }

    // Last-resort pairing. Teammates are still skipped when any other choice
    // exists; only a group with no other option can break the rule.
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

    // A complete matching with no teammate pair. Players with the fewest
    // allowed opponents go first, so a safe matching is found when one exists.
    function mateSafeMatching(members) {
      const pool = members.slice();
      const pairs = [];
      let budget = 200000;
      function dfs() {
        if (pool.length === 0) return true;
        if (--budget < 0) return false;
        let bi = 0, bestC = Infinity;
        for (let i = 0; i < pool.length; i++) {
          let c = 0;
          for (let j = 0; j < pool.length; j++) {
            if (j === i || mates(pool[i], pool[j]) || played.has(pairKey(pool[i], pool[j]))) continue;
            c++;
          }
          if (c < bestC) { bestC = c; bi = i; }
          if (c === 0) break;
        }
        const a = pool.splice(bi, 1)[0];
        for (let k = 0; k < pool.length; k++) {
          const b = pool[k];
          if (mates(a, b) || played.has(pairKey(a, b))) continue;
          pool.splice(k, 1); pairs.push([a, b]);
          if (dfs()) return true;
          pairs.pop(); pool.splice(k, 0, b);
        }
        pool.splice(bi, 0, a);
        return false;
      }
      return dfs() ? pairs.slice() : null;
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
              list[i] = [a, d]; list[j] = [c, b]; changed = true; break;
            }
            if (!mates(a, c) && !mates(d, b)
              && !played.has(pairKey(a, c)) && !played.has(pairKey(d, b))) {
              list[i] = [a, c]; list[j] = [d, b]; changed = true; break;
            }
          }
        }
        if (!changed) break;
      }
      return list;
    }

    function pairGroup(members) {
      if (members.length < 2) return [];
      const pairs = halfMatching(members, true) || mateSafeMatching(members)
        || anyMatching(members);
      return colorSwaps(pairs);
    }

    const order = new Int32Array(n);
    const teamIdx = new Int32Array(teams.length);
    for (let i = 0; i < teams.length; i++) teamIdx[i] = i;
    const totals = new Float64Array(teams.length);
    const tPno = new Float64Array(teams.length);

    const totalRuns = from > ROUNDS ? 1 : runs;
    for (let run = 0; run < totalRuns; run++) {
      const rng = mulberry32((seed ^ Math.imul(run + 1, 0x9E3779B1)) >>> 0);
      score.set(cfg.score0);
      wc.set(cfg.wc0);
      bc.set(cfg.bc0);
      hist.set(cfg.hist0);
      res.fill(-1);
      opp.fill(-1);
      played = new Set(cfg.played0);
      for (let i = 0; i < n; i++) {
        let f = cfg.trendBias[i] + gauss(rng) * cfg.formSd[i];
        const u = rng();
        if (u < WEEK_SHOCK_P) f -= WEEK_SHOCK_Z * cfg.formSd[i];
        else if (u > 1 - WEEK_SHOCK_P) f += WEEK_SHOCK_Z * cfg.formSd[i];
        form[i] = f;
      }

      for (round = from; round <= ROUNDS; round++) {
        const avail = [];
        for (let i = 0; i < n; i++) {
          if (out[i]) continue;
          // a posted forfeit board keeps both players out of this round's pool
          if (round === from && cfg.forfeits && cfg.forfeits.includes(i)) continue;
          if ((halfByeRounds && halfByeRounds[i] && halfByeRounds[i].length
            ? halfByeRounds[i].includes(round)
            : halfByes[i] > 0 && round > ROUNDS - halfByes[i])) {
            score[i] += 0.5;
            res[i * ROUNDS + round - 1] = 0.5;
            continue;
          }
          if (zeroRounds[i] && zeroRounds[i].includes(round)) continue;
          avail.push(i);
        }
        if (avail.length % 2 === 1) {
          const ok = avail.filter((i) => !cfg.hadBye0[i] && !cfg.unrated[i] && halfByes[i] === 0);
          const pool = ok.length ? ok : avail.filter((i) => !cfg.hadBye0[i]);
          pool.sort((a, b) => score[a] - score[b] || pno[b] - pno[a]);
          const b = pool.length ? pool[0] : avail[avail.length - 1];
          score[b] += 1;
          res[b * ROUNDS + round - 1] = 1;
          avail.splice(avail.indexOf(b), 1);
        }

        // The organizers (or the official page) may already have paired this
        // round. Those boards are fixed: play them with the printed colors.
        const fixed = round === from && cfg.fixed && cfg.fixed.length ? cfg.fixed : null;
        if (fixed) {
          const here = new Set(avail);
          const used = new Set();
          for (const [a, b, w] of fixed) {
            if (!here.has(a) || !here.has(b) || used.has(a) || used.has(b)) continue;
            play(a, b, w, rng);
            used.add(a); used.add(b);
          }
          // anyone without a posted board is paired in score order, and never
          // with a teammate when another player is free
          const rest = avail.filter((i) => !used.has(i));
          rest.sort((x, y) => score[y] - score[x] || pno[x] - pno[y]);
          while (rest.length > 1) {
            const a = rest.shift();
            let pick = -1;
            for (let k = 0; k < rest.length && pick < 0; k++) {
              if (mates(a, rest[k]) || played.has(pairKey(a, rest[k]))) continue;
              pick = k;
            }
            if (pick < 0) pick = 0;
            play(a, rest.splice(pick, 1)[0], null, rng);
          }
          // a posted forfeit gives its point now, with no game played
          if (cfg.forfeitBoards) {
            for (const [a, b, w] of cfg.forfeitBoards) forfeit(w === a ? a : b, w === a ? b : a);
          }
        } else if (round === 1) {
          avail.sort((a, b) => pno[a] - pno[b]);
          const start = rng() < 0.5 ? 0 : 1;
          // teammates never play each other in round 1: swap partners if needed
          const avoidMates = (ups, lows) => {
            for (let b = 0; b < ups.length; b++) {
              if (!mates(ups[b], lows[b])) continue;
              for (let d = 1; d < ups.length; d++) {
                let done = false;
                for (const b2 of [b + d, b - d]) {
                  if (b2 < 0 || b2 >= ups.length) continue;
                  if (mates(ups[b], lows[b2]) || mates(ups[b2], lows[b])) continue;
                  const t = lows[b]; lows[b] = lows[b2]; lows[b2] = t;
                  done = true; break;
                }
                if (done) break;
              }
            }
          };
          if (cfg.accelerated) {
            // accelerated: pair inside the top half and the bottom half
            const half = avail.length / 2;
            for (const seg of [avail.slice(0, half), avail.slice(half)]) {
              const h = seg.length / 2;
              const ups = seg.slice(0, h);
              const lows = seg.slice(h);
              avoidMates(ups, lows);
              for (let b = 0; b < h; b++) {
                play(ups[b], lows[b], (b + start) % 2 === 0 ? ups[b] : lows[b], rng);
              }
            }
          } else {
            const half = avail.length / 2;
            const ups = avail.slice(0, half);
            const lows = avail.slice(half);
            avoidMates(ups, lows);
            for (let b = 0; b < half; b++) {
              play(ups[b], lows[b], (b + start) % 2 === 0 ? ups[b] : lows[b], rng);
            }
          }
        } else {
          const groups = new Map();
          const cut = Math.floor(n / 2);
          for (const i of avail) {
            const h = cfg.accelerated && round === 2 && pno[i] >= cut ? 1 : 0;
            const k = h * 1000 + Math.round(score[i] * 2);
            if (!groups.has(k)) groups.set(k, []);
            groups.get(k).push(i);
          }
          const keys = [...groups.keys()].sort((a, b) => b - a);
          let pending = [];
          // Every board of this round waits here, so a teammate pair can still
          // be swapped out before the games are played.
          const roundPairs = [];
          for (const k of keys) {
            let members = groups.get(k).sort((a, b) => pno[a] - pno[b]);
            for (const p of [...pending]) {
              const q = members.find((m) => !played.has(pairKey(p, m)) && !mates(p, m));
              if (q != null) {
                roundPairs.push([p, q]);
                members = members.filter((m) => m !== q);
                pending = pending.filter((x) => x !== p);
              }
            }
            const dropLowest = () => {
              let idx = members.length - 1;
              while (idx > 0 && cfg.unrated[members[idx]]) idx--;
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
            for (const [a, b] of pairs) roundPairs.push([a, b]);
          }
          if (pending.length > 1) {
            for (const [a, b] of pairGroup(pending)) roundPairs.push([a, b]);
          }
          repairMates(roundPairs);
          for (const [a, b] of roundPairs) play(a, b, null, rng);
        }
      }
      round = ROUNDS;

      // ---------------------------------------------------------- standings
      // Real US Chess tiebreaks, not the pairing number: Modified Median,
      // then Solkoff, then cumulative score.
      const mm = new Float64Array(n), solk = new Float64Array(n), cum = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        let run = 0;
        const list = [];
        for (let r = 0; r < ROUNDS; r++) {
          const rres = res[i * ROUNDS + r];
          if (rres >= 0) run += rres;
          cum[i] += run;
          const o = opp[i * ROUNDS + r];
          if (o < 0) {
            // Rounds already played keep their opponents in cfg.opp0. A
            // forfeit there is stored as the value n: no game was played,
            // so it counts like a draw with a virtual opponent on 0.5.
            const past = cfg.opp0 ? cfg.opp0[i * ROUNDS + r] : -1;
            if (past === n) { list.push(0.5); solk[i] += 0.5; }
            else if (past >= 0) { list.push(score[past]); solk[i] += score[past]; }
            continue;
          }
          list.push(score[o]);
          solk[i] += score[o];
        }
        list.sort((a, b) => a - b);
        let s = 0;
        for (const v of list) s += v;
        if (list.length >= 2) {
          s -= list[0];
          if (score[i] >= ROUNDS / 2 && list.length >= 3) s -= list[list.length - 1];
        }
        mm[i] = s;
      }
      for (let i = 0; i < n; i++) order[i] = i;
      const ord = Array.from(order).sort((a, b) => score[b] - score[a]
        || mm[b] - mm[a] || solk[b] - solk[a] || cum[b] - cum[a] || pno[a] - pno[b]);
      let pos = 0;
      while (pos < n) {
        let end = pos;
        const s = score[ord[pos]];
        while (end + 1 < n && score[ord[end + 1]] === s) end++;
        const k = end - pos + 1;
        for (let j = pos; j <= end; j++) {
          const i = ord[j];
          place[i] += pos + 1 + (k - 1) / 2;
          if (pos === 0) first[i] += 1 / k;
          if (pos < 3) top3[i] += Math.min(k, 3 - pos) / k;
        }
        pos = end + 1;
      }

      const best = Math.round(score[ord[0]] * 2);
      winScore[best]++;
      const cutIdx = Math.min(medalPlaces, n) - 1;
      const cut = score[ord[cutIdx]];
      cutScore[Math.round(cut * 2)]++;
      for (let i = 0; i < n; i++) {
        sum[i] += score[i];
        dist[i * R2 + Math.round(score[i] * 2)]++;
        if (score[i] >= cut) medal[i]++;
      }

      // class medals: the best three in each class on score, then pairing number
      for (let c = 0; c < nClass; c++) {
        let taken = 0;
        for (let j = 0; j < n && taken < 3; j++) {
          const i = ord[j];
          if (classOf[i] !== c) continue;
          clsMedal[i]++;
          if (taken === 0) clsWin[i]++;
          taken++;
        }
      }

      // teams: the best three scores, then the sum of their Modified Median
      for (let ti = 0; ti < teams.length; ti++) {
        const idxs = teams[ti].idxs;
        let total = 0, tb = 0, tb2 = 0;
        const best = [];
        for (let k = 0; k < idxs.length; k++) best.push(idxs[k]);
        best.sort((a, b) => score[b] - score[a] || mm[b] - mm[a] || solk[b] - solk[a]);
        const cnt = Math.min(3, best.length);
        for (let k = 0; k < cnt; k++) { total += score[best[k]]; tb += mm[best[k]]; tb2 += solk[best[k]]; }
        totals[ti] = total;
        tPno[ti] = tb * 10000 + tb2;
      }
      const sortedTeams = Array.from(teamIdx).sort((a, b) => totals[b] - totals[a] || tPno[a] - tPno[b]);
      for (let k = 0; k < sortedTeams.length; k++) {
        const ti = sortedTeams[k];
        teamSum[ti] += totals[ti];
        teamRank[ti] += k + 1;
        if (k === 0) teamFirst[ti]++;
        if (k < teamTrophies) teamTrophy[ti]++;
      }
    }

    return {
      n, runs: totalRuns, fromRound: from,
      sum, dist, medal, clsMedal, clsWin, first, top3, place,
      winScore, cutScore, nextPts, nextW, nextD, nextL, nextOpp,
      teamSum, teamTrophy, teamFirst, teamRank, matePairs, mateRounds,
    };
  }

  function merge(a, b) {
    if (!a) return b;
    const add = (x, y) => { for (let i = 0; i < x.length; i++) x[i] += y[i]; };
    add(a.sum, b.sum); add(a.dist, b.dist); add(a.medal, b.medal);
    add(a.clsMedal, b.clsMedal); add(a.clsWin, b.clsWin);
    add(a.first, b.first); add(a.top3, b.top3); add(a.place, b.place);
    add(a.winScore, b.winScore); add(a.cutScore, b.cutScore);
    add(a.nextPts, b.nextPts); add(a.nextW, b.nextW);
    add(a.nextD, b.nextD); add(a.nextL, b.nextL);
    add(a.teamSum, b.teamSum); add(a.teamTrophy, b.teamTrophy);
    add(a.teamFirst, b.teamFirst);     add(a.teamRank, b.teamRank);
    a.matePairs = (a.matePairs || 0) + (b.matePairs || 0);
    for (let i = 0; i < a.nextOpp.length; i++) {
      for (const [k, v] of b.nextOpp[i]) {
        const m = a.nextOpp[i].get(k);
        if (m) { m.c += v.c; m.e += v.e; } else a.nextOpp[i].set(k, { c: v.c, e: v.e });
      }
    }
    a.runs += b.runs;
    return a;
  }

  globalThis.LiveSim = { simulate, merge, ROUNDS, R2 };
})();
