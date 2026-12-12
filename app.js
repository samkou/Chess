// App logic: player views, compare tool, watchlist and team analysis. Reads data.json.

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');

let DATA, P, N, SIMS, DSIMS, DRUNS, R2, SC, LIVE16, byIndex, idIndex, pairMap, teamPrizeByName, PUB;
const state = {
  sel: 0, sort: 'avg', q: '', teamSel: null, watch: new Set(), order: [],
  live: new Map(), liveRound: 1,
};

// Every grade section plays under its own award list. The app reads one
// data file at a time; the grade picker reloads the page with ?g=<slug>.
const GRADES = [
  { slug: '', label: '2nd Grade' },
  { slug: 'kindergarten', label: 'Kindergarten' },
  { slug: '1st-grade', label: '1st Grade' },
  { slug: '3rd-grade', label: '3rd Grade' },
  { slug: '4th-grade', label: '4th Grade' },
  { slug: '5th-grade', label: '5th Grade' },
  { slug: '6th-grade', label: '6th Grade' },
  { slug: '7th-grade', label: '7th Grade' },
  { slug: '8th-grade', label: '8th Grade' },
  { slug: '9th-grade', label: '9th Grade' },
  { slug: '10th-grade', label: '10th Grade' },
  { slug: '11th-grade', label: '11th Grade' },
  { slug: '12th-grade', label: '12th Grade' },
];
const gradeSlug = () => new URLSearchParams(location.search).get('g') || '';
const gradeLabel = () => (GRADES.find((g) => g.slug === gradeSlug()) || GRADES[0]).label;
const dataUrl = () => (gradeSlug() ? `data/sections/${gradeSlug()}/data.json` : 'data.json');

const fmtPts = (x) => (Math.round(x * 10) / 10).toFixed(1);
const pct = (x, d = 1) => (x * 100).toFixed(d) + '%';
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const band = (x) => 1.96 * Math.sqrt(Math.max(0, x * (1 - x)) / SIMS);
const pctB = (x) => (x > 0 && x < 1
  ? `${pct(x)} <span class="pm" title="95% sampling error on ${SIMS} runs">±${(band(x) * 100).toFixed(1)}</span>`
  : pct(x));

function setupGradePicker() {
  const sel = $('#grade');
  if (!sel) return;
  sel.innerHTML = GRADES.map((g) => `<option value="${g.slug}">${g.label}</option>`).join('');
  sel.value = gradeSlug();
  sel.addEventListener('change', () => {
    location.href = sel.value ? `${location.pathname}?g=${encodeURIComponent(sel.value)}` : location.pathname;
  });
}

async function init() {
  setupGradePicker();
  DATA = await fetch(dataUrl(), { cache: 'no-store' }).then((r) => r.json());
  P = DATA.players;
  N = P.length;
  SIMS = DATA.meta.sims;
  // run-by-run detail may be stored for fewer runs than the totals use
  DSIMS = DATA.meta.detailSims || SIMS;
  // the opponent tables count this many runs (the rest of the totals use SIMS)
  DRUNS = DATA.meta.detailRuns || SIMS;
  R2 = DATA.meta.scoreBuckets;
  teamPrizeByName = new Map((DATA.teamPrizes || []).map((t) => [t.name, t]));
  PUB = await loadPublished();

  byIndex = new Map(P.map((p) => [p.i, p]));
  idIndex = new Map(P.filter((p) => p.uscf && p.uscf !== '0').map((p) => [p.uscf, p.i]));

  const bin = atob(DATA.scoresB64);
  SC = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) SC[i] = bin.charCodeAt(i);
  // the stored opponent pairs (the most likely ones for each player), for the compare tool
  pairMap = new Map();
  for (const p of P) {
    for (const o of p.opps) {
      const key = Math.min(p.i, o.i) * 1000 + Math.max(p.i, o.i);
      if (!pairMap.has(key)) {
        pairMap.set(key, { p: o.p, e: p.i < o.i ? o.e : +(1 - o.e).toFixed(4), r: o.r });
      }
    }
  }

  const when = new Date(DATA.meta.generated);
  const stamp = when.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  $('#meta').textContent =
    `${gradeLabel()} · ${N} players · ${DATA.meta.rounds} rounds · ${SIMS.toLocaleString()} simulated tournaments · data as of ${stamp}`;
  document.title = `${gradeLabel()} Swiss — Monte Carlo`;
  $('#title-grade').textContent = gradeLabel();

  const ratedCount = P.filter((p) => !p.estimated).length;
  const byes = P.reduce((a, p) => a + p.halfByes + p.zeroRounds.length, 0);
  $('#chips').innerHTML = [
    `<span class="chip"><b>${N}</b> players</span>`,
    `<span class="chip"><b>${ratedCount}</b> rated · ${N - ratedCount} estimated</span>`,
    `<span class="chip"><b>${byes}</b> requested byes</span>`,
    `<span class="chip"><b>7</b> rounds × <b>${SIMS}</b> sims</span>`,
    `<span class="chip">data as of <b>${esc(when.toLocaleDateString())}</b></span>`,
  ].join('');

  $('#m-players').textContent = N;
  if ($('#m-sims')) $('#m-sims').textContent = SIMS.toLocaleString();
  if ($('#m-lastyear')) $('#m-lastyear').textContent = P.filter((p) => p.lastYear).length;
  $('#m-fit').textContent = `rating ≈ ${DATA.meta.fit.intercept} + ${DATA.meta.fit.slope} × projected points`;
  if (DATA.meta.variance && $('#m-form')) {
    const v = DATA.meta.variance.formSd;
    $('#m-form').textContent = `${v.high} to ${v.unrated}`;
  }
  $('#m-class-tb').textContent = pct(DATA.meta.classTiebreak || 0, 0);
  $('#m-team-tb').textContent = pct(DATA.meta.teamTiebreak || 0, 0);
  if ($('#m-backtest')) {
    $('#m-backtest').textContent = '…';
    fetch('data/backtest-summary.json').then((r) => (r.ok ? r.json() : null)).then((b) => {
      if (!b) return;
      $('#m-backtest').textContent = `${b.players} ${b.event.toLowerCase()}`;
      // (the sentence in the page reads "47 2nd grade players")
      const el = $('#m-backtest-out');
      if (el) el.textContent = `The real event spread out ${b.realSd} points against the model's ${b.modelSd}` +
        ` (ratio ${b.ratio}).`;
    }).catch(() => {});
  }

  loadWatch();

  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'select' || tag === 'textarea') {
      if (e.key === 'Escape' && e.target.id === 'search') { e.target.value = ''; state.q = ''; initPlayers.redraw(); }
      return;
    }
    if (e.key === '/') {
      if (!$('#view-players').classList.contains('hidden')) { e.preventDefault(); $('#search').focus(); }
      return;
    }
    if (!$('#view-players').classList.contains('hidden') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      const at = state.order.indexOf(state.sel);
      const next = state.order[at + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next != null) { e.preventDefault(); selectPlayer(next); }
    }
    if (e.key === 'Enter' && !$('#view-players').classList.contains('hidden')) {
      $('#player-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  });

  document.addEventListener('click', (e) => {
    const w = e.target.closest('[data-watch]');
    if (w) { e.preventDefault(); e.stopPropagation(); toggleWatch(Number(w.dataset.watch)); return; }
    const pr = e.target.closest('[data-print]');
    if (pr) { e.preventDefault(); window.print(); return; }
    const op = e.target.closest('[data-player]');
    if (op) { selectPlayer(Number(op.dataset.player)); }
  });

  initPlayers();
  initTeams();
  initTabs();
  initCompare();
  renderPrizes();
  initLive();
  initPairings();

  // deep link: #p=<USCF id>
  const m = location.hash.match(/^#p=(.+)$/);
  if (m) {
    const id = decodeURIComponent(m[1]);
    const i = idIndex.get(id) ?? byIndex.get(Number(id))?.i;
    if (i != null) selectPlayer(i, false);
  }
  window.addEventListener('hashchange', () => {
    const mm = location.hash.match(/^#p=(.+)$/);
    if (!mm) return;
    const i = idIndex.get(decodeURIComponent(mm[1]));
    if (i != null && i !== state.sel) selectPlayer(i, false);
  });
}

/* ------------------------------------------------------------------ tabs */
function initTabs() {
  $('#tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    for (const t of $('#tabs').querySelectorAll('button')) t.classList.toggle('active', t === b);
    for (const v of ['players', 'teams', 'prizes', 'pairings', 'live', 'method']) {
      $('#view-' + v).classList.toggle('hidden', v !== b.dataset.tab);
    }
  });
}

/* --------------------------------------------------------------- players */
function initPlayers() {
  const list = $('#player-list');
  const draw = () => {
    const q = norm(state.q);
    let rows = P.filter((p) => !q || norm(p.name).includes(q));
    const cmp = {
      avg: (a, b) => b.avg - a.avg || a.name.localeCompare(b.name),
      rating: (a, b) => b.rating - a.rating,
      pFirst: (a, b) => b.pFirst - a.pFirst,
      pMedal: (a, b) => b.pMedal - a.pMedal,
      name: (a, b) => a.name.localeCompare(b.name),
    }[state.sort];
    rows.sort(cmp);
    state.order = rows.map((p) => p.i);
    if (!rows.length) { list.innerHTML = `<p class="empty">No player found.</p>`; return; }
    list.innerHTML = rows.map((p) => `
      <div class="prow${p.i === state.sel ? ' sel' : ''}" data-player="${p.i}">
        <span class="nm">${state.watch.has(p.i) ? '<span class="star">★</span> ' : ''}${esc(p.name)}</span>
        <span class="rt">${p.estimated ? '≈' : ''}${p.rating}</span>
        <span class="pts">${fmtPts(p.avg)}</span>
      </div>`).join('');
  };

  $('#search').addEventListener('input', (e) => { state.q = e.target.value; draw(); });
  $('#sort').addEventListener('change', (e) => { state.sort = e.target.value; draw(); });

  state.sel = [...P].sort((a, b) => b.avg - a.avg)[0].i;
  draw();
  renderPlayer();
  renderWatch();
  initPlayers.redraw = draw;
}

function selectPlayer(i, push = true) {
  if (!byIndex.has(i)) return;
  state.sel = i;
  if (initPlayers.redraw) initPlayers.redraw();
  renderPlayer();
  if (push) {
    const p = byIndex.get(i);
    history.replaceState(null, '', '#p=' + encodeURIComponent(p.uscf || i));
  }
  if (window.innerWidth < 1080) $('#player-detail').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function scoreChart(dist, modeScore) {
  const max = Math.max(...dist) || 1;
  const bars = dist.map((c, k) => {
    const h = Math.max(2, (c / max) * 100);
    return `<div class="bar${k / 2 === modeScore ? ' mode' : ''}" title="${k / 2} points: ${pct(c / SIMS)}">
      <div class="fill" style="height:${h}%"></div></div>`;
  }).join('');
  const labels = dist.map((_, k) => `<span>${k / 2}</span>`).join('');
  return `<div class="chart">${bars}</div><div class="x">${labels}</div>`;
}

// smallest score that reaches a target chance
function targetScore(dist, need, target) {
  for (let k = 0; k < dist.length; k++) {
    const atLeast = dist.slice(k).reduce((a, b) => a + b, 0) / SIMS;
    if (atLeast < 0.5) continue;
    if (need[k] != null && need[k] >= target) return k / 2;
  }
  return null;
}

function needTable(p) {
  const rows = [];
  for (let s = 0; s <= 7; s += 0.5) {
    const k = Math.round(s * 2);
    const atLeast = p.dist.slice(k).reduce((a, b) => a + b, 0) / SIMS;
    if (!atLeast) continue;
    const medal = p.need[k];
    const cls = p.needClass ? p.needClass[k] : null;
    rows.push(`<tr>
      <td class="num mono">${s.toFixed(1)}</td>
      <td class="num mono">${pct(atLeast, 0)}</td>
      <td class="num mono">${medal == null ? '—' : pct(medal, 0)}</td>
      ${p.class ? `<td class="num mono">${cls == null ? '—' : pct(cls, 0)}</td>` : ''}
    </tr>`);
  }
  const t50 = targetScore(p.dist, p.need, 0.5);
  const t90 = targetScore(p.dist, p.need, 0.9);
  const line = t50 == null ? 'No score gives a 50% medal chance in this field.'
    : `${t50.toFixed(1)} points or more: a medal in ${pct(p.need[Math.round(t50 * 2)] ?? 0, 0)} of those runs` +
      (t90 != null && t90 > t50 ? `, and ${t90.toFixed(1)} points for 90%` : '');
  return `
    <p class="hint" style="margin-top:-4px">Chance of a medal if the player scores exactly that many points.
      ${line ? `<b>${line}</b>.` : ''} A percentage counts the runs with that score only.</p>
    <table>
      <thead><tr><th class="num">Score</th><th class="num">Chance to score at least this</th>
        <th class="num">Medal if this score</th>${p.class ? '<th class="num">Class medal if this score</th>' : ''}</tr></thead>
      <tbody>${rows.join('')}</tbody>
    </table>`;
}

function pathBlock(p) {
  const cum = [];
  let t = 0;
  for (const r of p.rounds) {
    let w = 0, e = 0;
    for (const o of r) { w += o.p; e += o.e * o.p; }
    t += w ? e / w : 0;
    cum.push(fmtPts(t));
  }
  const modeChance = p.dist[Math.round(p.mode * 2)] / SIMS;
  return `<p class="path">${cum.map((c, r) => `<span>R${r + 1} <b>${c}</b></span>`).join('<i>→</i>')}</p>
    <p class="hint" style="margin-top:4px">Average score after each round from the most likely opponents,
      then the most likely finish: <b>${p.mode} points in ${pct(modeChance, 0)} of the runs</b>.</p>`;
}

function renderPlayer() {
  const p = byIndex.get(state.sel);
  const rounds = p.rounds;
  const byeRounds = [];
  for (let r = 1; r <= DATA.meta.rounds; r++) {
    if (p.halfByeRounds && p.halfByeRounds.includes(r)) byeRounds.push(`R${r} half`);
    else if ((!p.halfByeRounds || !p.halfByeRounds.length) && p.halfByes > 0 && r > DATA.meta.rounds - p.halfByes) byeRounds.push(`R${r} half`);
    if (p.zeroRounds.includes(r)) byeRounds.push(`R${r} zero`);
  }
  const alt = p.alt || [];
  const span = alt.length ? `<span class="pm" title="range from three more runs: draw chance 10%, draw chance 22%, and all ratings pulled 30% closer together">range ${fmtPts(Math.min(...alt))}–${fmtPts(Math.max(...alt))}</span>` : '';

  const oppRows = p.opps.map((o, idx) => {
    const op = byIndex.get(o.i);
    return `<tr class="clickable" data-player="${op.i}">
      <td class="num muted">${idx + 1}</td>
      <td><div class="who"><span>${esc(op.name)}</span>
        <span class="s">${op.estimated ? '≈' : ''}${op.rating} · ${fmtPts(op.avg)} pts/event</span></div></td>
      <td class="num mono">${pct(o.p, 1)}</td>
      <td class="num mono muted">${o.r ? 'round ' + o.r : '—'}</td>
      <td><div class="exp"><div class="track"><i style="width:${(o.e * 100).toFixed(0)}%"></i></div>
        <span class="mono">${o.e.toFixed(2)}</span></div></td>
    </tr>`;
  }).join('');

  const roundRows = rounds.map((ops, r) => {
    const bye = byeRounds.some((b) => b.startsWith(`R${r + 1}`));
    const chips = ops.map((o) => {
      const op = byIndex.get(o.i);
      const white = o.c >= 0.5;
      return `<span class="op" data-player="${op.i}" title="${esc(p.name)} has white in ${pct(o.c, 0)} of these games. Expected score ${o.e.toFixed(2)} of 1.">
        <i class="cl ${white ? 'w' : 'b'}"></i>${esc(op.name)} <span class="p">${pct(o.p, 0)}</span> <span class="e">${o.e.toFixed(2)}</span></span>`;
    }).join('');
    return `<tr>
      <td class="mono nowrap" style="width:74px">Round ${r + 1}</td>
      <td><div class="rbt">${bye ? '<span class="muted">requested bye</span>' : (chips || '<span class="muted">—</span>')}</div></td>
    </tr>`;
  }).join('');

  const watched = state.watch.has(p.i);
  $('#player-detail').innerHTML = `
    <section class="panel">
      <div class="dhead">
        <div>
          <h1>${esc(p.name)} ${p.estimated ? '<span class="badge">unrated · estimated</span>' : ''}</h1>
          <div class="facts">
            <span>Rating <b>${p.estimated ? '≈' : ''}${p.rating}</b></span>
            <span>USCF ${esc(p.uscf || '—')}</span>
            <span>Organizer projected ${p.proj.toFixed(1)}</span>
            <span>Byes: ${byeRounds.length ? esc(byeRounds.join(', ')) : 'none'}</span>
            ${pairingText(p)}
            ${p.lastYear ? `<span>Last year: <b>${p.lastYear.pts.toFixed(1)}</b> points (${esc(p.lastYear.section)}${p.lastYear.place ? ', place ' + p.lastYear.place : ''})</span>` : ''}
          </div>
        </div>
        <div class="row" style="margin:0">
          <button class="btn" data-watch="${p.i}">${watched ? '★ In watchlist' : '☆ Watch'}</button>
          <button class="btn" data-print="1">Print sheet</button>
        </div>
      </div>
      <div class="kpis">
        <div class="kpi"><div class="k">Expected points</div><div class="v">${fmtPts(p.avg)}<span class="muted" style="font-size:13px"> / 7</span></div>
          <div class="k" style="text-transform:none;letter-spacing:0">swing ±${p.sd ?? '—'} points</div>
          <div class="k">${span}</div></div>
        <div class="kpi"><div class="k">Most likely score</div><div class="v">${p.mode}</div></div>
        <div class="kpi"><div class="k">Chance of 1st</div><div class="v">${pctB(p.pFirst)}</div></div>
        <div class="kpi"><div class="k">Chance of top 3</div><div class="v">${pctB(p.pTop3)}</div></div>
        <div class="kpi"><div class="k">Average place</div><div class="v">${p.avgPlace.toFixed(1)}</div></div>
        <div class="kpi"><div class="k">Medal (top 25)</div><div class="v">${pctB(p.pMedal)}</div></div>
        <div class="kpi"><div class="k">Class medal</div><div class="v">${p.class ? pctB(p.pClass) : '—'}</div>
          <div class="k" style="text-transform:none;letter-spacing:0">${p.class ? esc(p.class) : 'no class prize'}</div></div>
      </div>
    </section>

    <section class="panel body-pad">
      <h3>Final score distribution</h3>
      ${scoreChart(p.dist, p.mode)}
    </section>

    <section class="panel body-pad">
      <h3>Likely path</h3>
      ${pathBlock(p)}
    </section>

    <section class="panel body-pad">
      <h3>What score do I need</h3>
      ${needTable(p)}
    </section>

    <section class="panel body-pad">
      <h3>Most likely matchups</h3>
      <p class="hint" style="margin-top:-4px">Chance to meet in at least one round, the most likely round, and the average points for ${esc(p.name.split(' ')[0])} in that game over ${DRUNS.toLocaleString()} runs.</p>
      <table>
        <thead><tr><th class="num">#</th><th>Opponent</th><th class="num">Chance to meet</th><th class="num">Likely round</th><th>Avg points in the game</th></tr></thead>
        <tbody>${oppRows}</tbody>
      </table>
    </section>

    <section class="panel body-pad">
      <h3>Round by round</h3>
      <p class="hint" style="margin-top:-4px">Five most likely opponents in each round. The square is the color (white or black), the next number is the chance to meet that round, the last number is the average points.</p>
      <table><tbody>${roundRows}</tbody></table>
    </section>`;
}

/* ------------------------------------------------------------- watchlist */
function loadWatch() {
  try {
    const raw = JSON.parse(localStorage.getItem('swiss2.watch') || '[]');
    state.watch = new Set(raw.filter((i) => byIndex.has(i)));
  } catch { state.watch = new Set(); }
}

function saveWatch() {
  localStorage.setItem('swiss2.watch', JSON.stringify([...state.watch]));
}

function toggleWatch(i) {
  if (state.watch.has(i)) state.watch.delete(i); else state.watch.add(i);
  saveWatch();
  renderWatch();
  renderPlayer();
  if (initPlayers.redraw) initPlayers.redraw();
}

function renderWatch() {
  const el = $('#watch');
  const ids = [...state.watch].filter((i) => byIndex.has(i))
    .sort((a, b) => byIndex.get(b).avg - byIndex.get(a).avg);
  if (!ids.length) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.innerHTML = `
    <h3>Watchlist · ${ids.length}</h3>
    <table>
      <thead><tr><th>Player</th><th class="num">Rating</th><th class="num">Exp. pts</th>
        <th class="num">Medal</th><th class="num">Class</th><th class="num"></th></tr></thead>
      <tbody>${ids.map((i) => {
        const p = byIndex.get(i);
        return `<tr class="clickable" data-player="${i}">
          <td><div class="who"><span>${esc(p.name)}</span>
            <span class="s">${esc(p.team || 'no team')}</span></div></td>
          <td class="num mono">${p.estimated ? '≈' : ''}${p.rating}</td>
          <td class="num mono"><b>${fmtPts(p.avg)}</b></td>
          <td class="num mono">${pct(p.pMedal, 0)}</td>
          <td class="num mono muted">${p.class ? pct(p.pClass, 0) : '—'}</td>
          <td class="num"><button class="x-btn" data-watch="${i}" title="Remove from watchlist">✕</button></td>
        </tr>`;
      }).join('')}</tbody>
    </table>`;
}

/* --------------------------------------------------------------- compare */
function initCompare() {
  const opts = [...P].sort((a, b) => b.rating - a.rating)
    .map((p) => `<option value="${p.i}">${esc(p.name)} (${p.estimated ? '≈' : ''}${p.rating})</option>`).join('');
  $('#cmp-a').innerHTML = opts;
  $('#cmp-b').innerHTML = opts;
  $('#cmp-a').value = state.sel;
  $('#cmp-b').value = [...P].sort((a, b) => b.avg - a.avg)[1].i;
  $('#cmp-a').addEventListener('change', renderCompare);
  $('#cmp-b').addEventListener('change', renderCompare);
  renderCompare();
}

function renderCompare() {
  const a = Number($('#cmp-a').value);
  const b = Number($('#cmp-b').value);
  const out = $('#cmp-out');
  if (a === b) { out.innerHTML = '<p class="hint">Pick two different players.</p>'; return; }
  const pa = byIndex.get(a), pb = byIndex.get(b);
  const key = Math.min(a, b) * 1000 + Math.max(a, b);
  const rec = pairMap.get(key);
  const exp = rec ? (a < b ? rec.e : +(1 - rec.e).toFixed(4)) : null;
  out.innerHTML = `
    <table>
      <thead><tr><th>Player</th><th class="num">Rating</th><th class="num">Exp. pts</th>
        <th class="num">Expected points in this game</th><th class="num">Medal</th></tr></thead>
      <tbody>
        <tr><td>${esc(pa.name)}</td><td class="num mono">${pa.estimated ? '≈' : ''}${pa.rating}</td>
          <td class="num mono">${fmtPts(pa.avg)}</td>
          <td class="num mono">${exp == null ? '—' : exp.toFixed(2)}</td>
          <td class="num mono muted">${pct(pa.pMedal, 0)}</td></tr>
        <tr><td>${esc(pb.name)}</td><td class="num mono">${pb.estimated ? '≈' : ''}${pb.rating}</td>
          <td class="num mono">${fmtPts(pb.avg)}</td>
          <td class="num mono">${exp == null ? '—' : (1 - exp).toFixed(2)}</td>
          <td class="num mono muted">${pct(pb.pMedal, 0)}</td></tr>
      </tbody>
    </table>
    <p class="hint">${rec
      ? `Chance they meet in at least one round: <b>${pct(rec.p)}</b>. Most likely round: <b>${rec.r}</b>.`
      : 'The model does not list a round in which these two meet. Their chance to meet is below the most likely opponents shown.'}</p>`;
}

/* ------------------------------------------------------------------ teams */
// Team names come from the school on the entry list, so the table opens ready.
function initTeams() {
  const map = new Map();
  for (const p of P) if (p.team) map.set(p.i, p.team);
  state.teamData = computeTeams(map);
  renderTeams();
  $('#team-detail').classList.add('hidden');
}

function computeTeams(map) {
  const groups = new Map();
  for (const [i, t] of map) {
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(i);
  }

  const teams = [];
  for (const [name, idxs] of groups) {
    const totals = new Float64Array(DSIMS);
    const inTop3 = new Map(idxs.map((i) => [i, 0]));
    for (let s = 0; s < DSIMS; s++) {
      const vals = idxs.map((i) => [i, SC[s * N + i] / 2]);
      vals.sort((a, b) => b[1] - a[1]);
      const take = vals.slice(0, 3);
      let sum = 0;
      for (const [i, v] of take) { sum += v; inTop3.set(i, inTop3.get(i) + 1); }
      totals[s] = sum;
    }
    teams.push({ name, idxs, totals, inTop3, first: 0 });
  }

  for (let s = 0; s < DSIMS; s++) {
    let best = -1;
    for (const t of teams) if (t.totals[s] > best) best = t.totals[s];
    let tied = 0;
    for (const t of teams) if (t.totals[s] === best) tied++;
    for (const t of teams) if (t.totals[s] === best) t.first += 1 / tied;
  }

  for (const t of teams) {
    let sum = 0;
    for (let s = 0; s < DSIMS; s++) sum += t.totals[s];
    t.avg = sum / DSIMS;
    let v = 0;
    for (let s = 0; s < DSIMS; s++) v += (t.totals[s] - t.avg) ** 2;
    t.sd = Math.sqrt(v / DSIMS);
    t.pFirst = t.first / DSIMS;
    t.dist = new Array(43).fill(0);
    for (let s = 0; s < DSIMS; s++) t.dist[Math.round(t.totals[s] * 2)]++;
    t.counted = Math.min(3, t.idxs.length);
  }
  teams.sort((a, b) => b.avg - a.avg);

  return { teams, byName: new Map(teams.map((t) => [t.name, t])) };
}

function renderTeams() {
  const all = state.teamData.teams;
  const teams = all.filter((t) => t.idxs.length >= 2);
  const single = all.length - teams.length;
  const tp = teamPrizeByName;
  const withTrophy = tp.size > 0;
  const rows = teams.map((t, idx) => {
    const top3 = [...t.idxs].sort((a, b) => byIndex.get(b).avg - byIndex.get(a).avg).slice(0, 3);
    const alt = tp.get(t.name)?.altAvg || [];
    const range = alt.length ? ` <span class="pm">(${fmtPts(Math.min(...alt))}–${fmtPts(Math.max(...alt))})</span>` : '';
    return `<tr class="clickable" data-team="${esc(t.name)}">
      <td class="num muted">${idx + 1}</td>
      <td><div class="who"><span>${esc(t.name)}</span>
        <span class="s">${t.idxs.length} player${t.idxs.length === 1 ? '' : 's'}${t.idxs.length < 3 ? ' · fewer than 3 counted' : ''}</span></div></td>
      <td>${top3.map((i) => esc(byIndex.get(i).name)).join('<br>')}</td>
      <td class="num mono"><b>${fmtPts(t.avg)}</b>${range}</td>
      <td class="num mono">${withTrophy && tp.has(t.name) ? pct(tp.get(t.name).pFirst) : pct(t.pFirst)}</td>
      ${withTrophy ? `<td class="num mono">${tp.has(t.name) ? '<b>' + pct(tp.get(t.name).pTrophy) + '</b>' : '—'}</td>` : ''}
      <td class="num mono muted">${t.sd.toFixed(2)}</td>
    </tr>`;
  }).join('');

  $('#team-results').innerHTML = `
    <h2>Team standings — top 3 players count</h2>
    <p class="hint" style="margin-top:-6px">Team names come from the school on the entry list.
      Expected team total out of 21 points, with the range from the other model settings.
      P(team 1st) is the chance of the highest team total, with the team tiebreak applied.
      ${single ? `${single} school${single === 1 ? '' : 's'} with only one player ${single === 1 ? 'is' : 'are'} not listed.` : ''}</p>
    <table>
      <thead><tr><th class="num">#</th><th>Team</th><th>Likely counted players</th>
        <th class="num">E[top-3 total]</th><th class="num">P(team 1st)</th>
        ${withTrophy ? '<th class="num">P(trophy)</th>' : ''}<th class="num">SD</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;

  $('#team-results').querySelectorAll('tr[data-team]').forEach((tr) => {
    tr.addEventListener('click', () => { state.teamSel = tr.dataset.team; renderTeamDetail(state.teamSel); });
  });
}

/* ------------------------------------------------------------------- live */
// The real event. Boards and results of each round are saved on the site
// server, so every phone sees the same event. After each round the app plays
// the rest of the tournament again from the real standings.
const LIVE = {
  key: gradeSlug() || '2nd-grade',
  rounds: {},
  updated: 0,
  round: 1,
  remote: 'loading',
  loaded: false,
  sim: null,
  cfg: null,
  state: null,
  runs: 40000,
  progress: 0,
  busy: false,
  parsed: null,
  find: '',
};
let PID_MAP = null;
let NAME_MAP = null;
const pidOf = (i) => (P[i].uscf && P[i].uscf !== '0' ? 'u' + P[i].uscf : 'n' + norm(P[i].name));
// The published pairings come from the official US Chess results page and are
// saved by sim/fetch-results.mjs. A saved board list for a round wins over them
// only while the official round is not finished. Once every official game of
// a round has a result, the official copy wins: an older saved copy with no
// results (or with first boards missing) must not hide a finished round.
const pubRound = (r) => (PUB && PUB.rounds && PUB.rounds[r]) || [];
const pubRoundDone = (r) => {
  const list = pubRound(r);
  const games = list.filter((b) => b.kind === 'game' || b.kind === 'forfeit');
  return games.length > 0 && games.every((b) => b.res != null);
};
const roundOf = (r) => {
  if (pubRoundDone(r)) return pubRound(r);
  const saved = (LIVE.rounds[r] && LIVE.rounds[r].boards) || [];
  return saved.length ? saved : pubRound(r);
};
const roundHasResult = (r) => roundOf(r).some((b) => b.res != null);

async function loadPublished() {
  const slug = gradeSlug() || '2nd-grade';
  try {
    const r = await fetch(`published/${slug}.json`, { cache: 'no-store' });
    if (!r.ok) return null;
    const j = await r.json();
    return j && j.rounds ? j : null;
  } catch (e) {
    return null;
  }
}

// How much of the event is finished in the file the page has now. A round is
// finished when it has boards and every board has a result. The count stops
// at the first round that is not finished. The pending posted round and the
// withdrawal lines (kind "out") do not finish a round on their own.
function pubFinished() {
  if (!PUB || !PUB.rounds) return 0;
  let done = 0;
  for (let r = 1; r <= DATA.meta.rounds; r++) {
    const list = PUB.rounds[r] || [];
    if (!list.length) break;
    const games = list.filter((b) => b.kind === 'game' || b.kind === 'forfeit');
    if (!games.length || games.some((b) => b.res == null)) break;
    done = r;
  }
  return done;
}

// The official results file is refreshed on the server after each round. The
// page loads it once at the start, so it checks the file again every minute.
// A fresh copy counts only when it holds no fewer finished rounds than the
// copy we have, and it changes the forecast at once.
let pubBusy = false;
async function refreshPublished() {
  if (pubBusy || !document.querySelector('#view-live')) return;
  pubBusy = true;
  try {
    const fresh = await loadPublished();
    if (!fresh) return;
    const before = (PUB && PUB.fetched) || '';
    if (fresh.fetched && fresh.fetched === before) return;
    if (pubFinished() > 0 && pubFinishedWith(fresh) < pubFinished()) return;
    PUB = fresh;
    pickRound();
    renderLiveEntry();
    rebuildLive();
  } finally {
    pubBusy = false;
  }
}

function pubFinishedWith(j) {
  if (!j || !j.rounds) return 0;
  let done = 0;
  for (let r = 1; r <= DATA.meta.rounds; r++) {
    const list = j.rounds[r] || [];
    if (!list.length) break;
    const games = list.filter((b) => b.kind === 'game' || b.kind === 'forfeit');
    if (!games.length || games.some((b) => b.res == null)) break;
    done = r;
  }
  return done;
}

function initLive() {
  PID_MAP = new Map();
  NAME_MAP = new Map();
  for (let i = 0; i < N; i++) { PID_MAP.set(pidOf(i), i); NAME_MAP.set(norm(P[i].name), i); }

  $('#live-rounds').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lround]');
    if (!b) return;
    LIVE.round = Number(b.dataset.lround);
    LIVE.pinned = true;
    LIVE.parsed = null;
    $('#live-paste').value = '';
    $('#live-parse-out').innerHTML = '';
    $('#live-save').disabled = true;
    renderLiveEntry();
  });
  $('#live-check').addEventListener('click', previewParse);
  $('#live-save').addEventListener('click', commitParse);
  $('#live-clear').addEventListener('click', () => clearRound(LIVE.round));
  $('#live-boards').addEventListener('change', onBoardEdit);
  $('#live-boards').addEventListener('click', onBoardRemove);
  $('#live-out').addEventListener('input', (e) => {
    if (e.target.id !== 'live-find') return;
    LIVE.find = e.target.value;
    renderLiveOut();
  });

  refreshLive();
  setInterval(() => { if (document.visibilityState === 'visible') refreshLive(); }, 6000);
  // The official results are copied to the server after each round. Check for
  // a newer copy every minute, then play only the rounds that are left.
  setInterval(() => { if (document.visibilityState === 'visible') refreshPublished(); }, 60000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') { refreshLive(); refreshPublished(); }
  });
}

async function fetchLive() {
  try {
    const r = await fetch(`api/live?g=${encodeURIComponent(LIVE.key)}`, { cache: 'no-store' });
    if (!r.ok) throw new Error('http ' + r.status);
    const j = await r.json();
    if (j.error) throw new Error(j.error);
    LIVE.remote = 'ok';
    return j;
  } catch (err) {
    LIVE.remote = 'local';
    try {
      const raw = localStorage.getItem('swiss2.live.' + LIVE.key);
      if (raw) return JSON.parse(raw);
    } catch (e) { /* no local copy */ }
    return { rounds: {}, updated: 0 };
  }
}

async function refreshLive() {
  if (LIVE.busy) return;
  LIVE.busy = true;
  const j = await fetchLive();
  LIVE.busy = false;
  const changed = !LIVE.loaded || j.updated !== LIVE.updated;
  LIVE.loaded = true;
  if (!changed) { renderStatus(); return; }
  LIVE.rounds = j.rounds || {};
  LIVE.updated = j.updated || 0;
  pickRound();
  renderLiveEntry();
  rebuildLive();
}

function pickRound() {
  if (LIVE.pinned) return;
  let last = 0;
  for (const k of Object.keys(LIVE.rounds)) if (roundOf(Number(k)).length) last = Math.max(last, Number(k));
  LIVE.round = Math.min(DATA.meta.rounds, last + 1);
}

async function postRound(r, boards) {
  LIVE.rounds[r] = { boards, t: Date.now() };
  LIVE.updated = Date.now();
  try { localStorage.setItem('swiss2.live.' + LIVE.key, JSON.stringify({ rounds: LIVE.rounds, updated: LIVE.updated })); } catch (e) { /* full */ }
  try {
    const edit = new URLSearchParams(location.search).get('edit');
    if (edit) { try { localStorage.setItem('swiss2.writekey', edit); } catch (e) { /* private mode */ } }
    const writeKey = (() => { try { return localStorage.getItem('swiss2.writekey') || ''; } catch (e) { return ''; } })();
    const res = await fetch(`api/live?g=${encodeURIComponent(LIVE.key)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(writeKey ? { 'x-live-key': writeKey } : {}) },
      body: JSON.stringify({ round: r, boards }),
    });
    if (!res.ok) throw new Error('http ' + res.status);
    LIVE.remote = 'ok';
  } catch (e) {
    LIVE.remote = 'local';
  }
  renderLiveEntry();
  rebuildLive();
}

async function clearRound(r) {
  if (!roundOf(r).length) return;
  if (!confirm(`Remove every board and result of round ${r}?`)) return;
  LIVE.rounds[r] = { boards: [], t: Date.now() };
  LIVE.updated = Date.now();
  try { localStorage.setItem('swiss2.live.' + LIVE.key, JSON.stringify({ rounds: LIVE.rounds, updated: LIVE.updated })); } catch (e) { /* full */ }
  try {
    const writeKey = (() => { try { return localStorage.getItem('swiss2.writekey') || ''; } catch (e) { return ''; } })();
    const res = await fetch(`api/live?g=${encodeURIComponent(LIVE.key)}&round=${r}`, {
      method: 'DELETE',
      headers: writeKey ? { 'x-live-key': writeKey } : {},
    });
    if (!res.ok) throw new Error('http ' + res.status);
    LIVE.remote = 'ok';
  } catch (e) {
    LIVE.remote = 'local';
  }
  renderLiveEntry();
  rebuildLive();
}

/* ------------------------------------------------------- entry of a round */
function renderRoundTabs() {
  $('#live-rounds').innerHTML = Array.from({ length: DATA.meta.rounds }, (_, k) => {
    const r = k + 1;
    const n = roundOf(r).filter((b) => b.kind === 'game').length;
    return `<button class="rtab${r === LIVE.round ? ' on' : ''}${n ? ' done' : ''}" data-lround="${r}">
      <span>Round ${r}</span><i>${n ? n : ''}</i></button>`;
  }).join('');
}

function renderStatus() {
  const el = $('#live-status');
  if (!el) return;
  const games = Object.keys(LIVE.rounds).reduce((a, k) => a + roundOf(Number(k)).filter((b) => b.kind === 'game').length, 0);
  const when = LIVE.updated ? new Date(LIVE.updated).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) : '—';
  const badge = LIVE.remote === 'ok'
    ? '<span class="sync ok" title="Saved on the site server. Every phone shows these results.">shared live</span>'
    : LIVE.remote === 'local'
      ? '<span class="sync warn" title="The server could not be reached. These results stay in this browser.">this browser only</span>'
      : '<span class="sync">checking…</span>';
  const st = LIVE.state;
  const sim = LIVE.sim;
  const cfg = LIVE.cfg;
  const total = DATA.meta.rounds;
  let runNote = '';
  if (cfg && sim) {
    const done = cfg.fromRound - 1;
    const left = Math.max(0, total - done);
    runNote = done === 0
      ? `<span class="chip">no round finished yet, <b>${sim.runs.toLocaleString()}</b> runs of rounds 1 to ${total}</span>`
      : done >= total
        ? `<span class="chip">all ${total} rounds finished, final standings</span>`
        : `<span class="chip">rounds 1 to ${done} are real, rounds ${done + 1} to ${total} are played <b>${sim.runs.toLocaleString()}</b> times</span>`;
  } else if (LIVE.progress > 0) {
    runNote = `<span class="chip">simulating the rounds that are left, ${Math.round(LIVE.progress * 100)}%</span>`;
  } else {
    runNote = '<span class="chip">no simulation yet</span>';
  }
  const pubNote = PUB && PUB.fetched
    ? `<span class="chip" title="Time of the last copy of the official results">official results copied <b>${esc(new Date(PUB.fetched).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }))}</b></span>`
    : '';
  el.innerHTML = `${badge}
    <span class="chip"><b>${games}</b> boards saved</span>
    <span class="chip">last change <b>${when}</b></span>
    ${pubNote}
    ${runNote}`;
}

function renderLiveEntry() {
  renderRoundTabs();
  renderStatus();
  renderBoards();
}

function boardResult(b, i) {
  if (i == null) return null;
  if (b.kind === 'game' || b.kind === 'forfeit') return b.w === pidOf(i) ? b.res : 1 - b.res;
  if (b.w === pidOf(i)) return b.kind === 'out' ? 0 : b.res;
  return null;
}

function renderBoards() {
  const r = LIVE.round;
  const list = roundOf(r);
  const games = list.filter((b) => b.kind === 'game').length;
  $('#live-count').textContent = list.length ? `· ${games} board${games === 1 ? '' : 's'}` : '· none yet';
  if (!list.length) {
    $('#live-boards').innerHTML = `<p class="hint">No results for round ${r} yet. Paste them on the left, or add a line
      <code>Doe, Jane ; Smith, John ; 1-0</code>.</p>`;
    return;
  }
  const played = list.filter((b) => b.kind === 'game' && b.res != null).length;
  const rows = list.map((b, k) => {
    const wi = PID_MAP.get(b.w);
    if (wi == null) return '';
    if (b.kind === 'game') {
      const bi = PID_MAP.get(b.b);
      if (bi == null) return '';
      return `<div class="lv-row">
        <span class="lv-idx muted">${k + 1}</span>
        <span class="lv-p"><span class="cl w"></span>${esc(P[wi].name)}</span>
        <span class="lv-p"><span class="cl b"></span>${esc(P[bi].name)}</span>
        <select class="lv-res" data-board="${k}">
          <option value="none"${b.res == null ? ' selected' : ''}>not played</option>
          <option value="1"${b.res === 1 ? ' selected' : ''}>1-0</option>
          <option value="0.5"${b.res === 0.5 ? ' selected' : ''}>½-½</option>
          <option value="0"${b.res === 0 ? ' selected' : ''}>0-1</option>
        </select>
        <button class="x-btn" data-drop="${k}" title="Remove this board">✕</button>
      </div>`;
    }
    return `<div class="lv-row lv-bye">
      <span class="lv-idx muted">${k + 1}</span>
      <span class="lv-p">${esc(P[wi].name)}</span>
      <span class="lv-p muted">${b.kind === 'out' ? 'withdrawn' : 'no game'}</span>
      <select class="lv-res" data-board="${k}">
        <option value="1"${b.kind === 'bye' && b.res === 1 ? ' selected' : ''}>bye 1</option>
        <option value="0.5"${b.kind === 'bye' && b.res === 0.5 ? ' selected' : ''}>bye ½</option>
        <option value="0"${b.kind === 'bye' && b.res === 0 ? ' selected' : ''}>bye 0</option>
        <option value="out"${b.kind === 'out' ? ' selected' : ''}>withdrawn</option>
      </select>
      <button class="x-btn" data-drop="${k}" title="Remove this line">✕</button>
    </div>`;
  }).join('');
  const unpaired = N - new Set(list.filter((b) => b.kind === 'game').flatMap((b) => [b.w, b.b])).size;
  const official = !(LIVE.rounds[r] && LIVE.rounds[r].boards);
  $('#live-boards').innerHTML = `<div class="lv-head"><span></span><span>White</span><span>Black</span><span class="num">Result</span><span></span></div>
    <div class="lv-scroll">${rows || '<p class="hint">Nothing to show.</p>'}</div>
    ${official && games ? `<p class="hint">These pairings come from the official US Chess page.
      ${played} of ${games} games have a result. Set the result of each finished game and it is saved for everyone.</p>` : ''}
    ${games && unpaired > 0 ? `<p class="hint">${unpaired} player${unpaired === 1 ? '' : 's'} without a game in this round.</p>` : ''}`;
}

function onBoardEdit(e) {
  const sel = e.target.closest('select[data-board]');
  if (!sel) return;
  const r = LIVE.round;
  const list = roundOf(r).slice();
  const k = Number(sel.dataset.board);
  const b = list[k];
  if (!b) return;
  if (sel.value === 'out') { list[k] = { w: b.w, b: null, res: 0, kind: 'out' }; }
  else if (sel.value === 'none') { list[k] = { ...b, res: null }; }
  else if (b.kind === 'game') { list[k] = { ...b, res: Number(sel.value) }; }
  else { list[k] = { w: b.w, b: null, res: Number(sel.value), kind: 'bye' }; }
  postRound(r, list);
}

function onBoardRemove(e) {
  const btn = e.target.closest('[data-drop]');
  if (!btn) return;
  const r = LIVE.round;
  const list = roundOf(r).slice();
  list.splice(Number(btn.dataset.drop), 1);
  postRound(r, list);
}

/* ----------------------------------------------------------- paste parser */
function cleanName(raw) {
  return String(raw)
    .replace(/^\s*(?:board\s*)?\d+\s*[.):-]?\s+/i, '')
    .replace(/\((?:uscf\s*)?\d+\)/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function whiteResult(s) {
  const t = String(s).trim().toLowerCase().replace(/\s+/g, '');
  if (['1-0', '1–0', '1:0'].includes(t)) return 1;
  if (['0-1', '0–1', '0:1'].includes(t)) return 0;
  if (['1/2-1/2', '½-½', '½–½', '.5-.5', '0.5-0.5'].includes(t)) return 0.5;
  if (['1', 'w', 'win', '+'].includes(t)) return 1;
  if (['0', 'l', 'loss', '-'].includes(t)) return 0;
  if (['½', '.5', '0.5', '=', 'd', 'draw'].includes(t)) return 0.5;
  if (['out', 'wd', 'wtd', 'withdrew', 'withdrawn'].includes(t)) return -1;
  return null;
}

function matchPlayer(raw) {
  const s = cleanName(raw);
  if (!s) return { err: 'empty name' };
  if (/^\d{6,8}$/.test(s)) {
    const i = PID_MAP.get('u' + s);
    return i == null ? { err: `no player with US Chess id ${s}` } : { i };
  }
  const n = norm(s);
  if (!n) return { err: 'empty name' };
  const direct = NAME_MAP.get(n);
  if (direct != null) return { i: direct };
  // a partly typed name: one player must contain it in the exact order
  const hits = [];
  for (const [key, i] of NAME_MAP) if (key.includes(n)) hits.push(i);
  if (hits.length === 1) return { i: hits[0] };
  if (hits.length > 1) return { err: `${hits.length} players match “${s}”` };
  return { err: `no player found for “${s}”` };
}

const BYE_WORD = /^(bye|full\s*bye|half\s*bye|h\.?\s*bye|unpaired)$/i;

function parseRound(text) {
  const boards = [], bad = [];
  const used = new Map();
  for (const rawLine of String(text).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] === '#') continue;
    let w = '', b = '', res = null;
    let parts = line.split(/\s*[;\t|]\s*/).filter((x) => x !== '');
    if (parts.length === 3) {
      [w, b, res] = parts;
    } else if (parts.length === 2 && /^(1|0|½|\.5|0\.5|w|l|d|=|out|wd)$/i.test(parts[1].trim())) {
      w = parts[0]; b = 'bye'; res = parts[1];
    } else {
      const tok = /(1-0|0-1|1\/2-1\/2|½-½|½–½|\.5-\.5|0\.5-0\.5)\s*$/.exec(line);
      if (!tok) { bad.push(line); continue; }
      res = tok[1];
      const rest = line.slice(0, tok.index).trim().replace(/[,;]\s*$/, '');
      const vs = rest.split(/\s+(?:vs\.?|v\.?|versus)\s+|\s+[–—-]\s+/i);
      if (vs.length === 2) { w = vs[0].trim(); b = vs[1].trim(); }
      else if (vs.length === 1) { w = vs[0].trim(); b = 'bye'; }
      else { bad.push(line); continue; }
    }
    const wm = matchPlayer(w);
    if (wm.err) { bad.push(`${line} — ${wm.err}`); continue; }
    if (used.has(wm.i)) { bad.push(`${line} — ${P[wm.i].name} is already on another board in this paste`); continue; }
    const isBye = !b || BYE_WORD.test(b);
    if (isBye) {
      const v = res == null ? 1 : whiteResult(res);
      if (v == null) { bad.push(`${line} — result not read`); continue; }
      if (v === -1) boards.push({ w: pidOf(wm.i), b: null, res: 0, kind: 'out' });
      else boards.push({ w: pidOf(wm.i), b: null, res: v, kind: 'bye' });
      used.set(wm.i, 1);
      continue;
    }
    const bm = matchPlayer(b);
    if (bm.err) { bad.push(`${line} — ${bm.err}`); continue; }
    if (bm.i === wm.i) { bad.push(`${line} — a player cannot play himself or herself`); continue; }
    if (used.has(bm.i)) { bad.push(`${line} — ${P[bm.i].name} is already on another board in this paste`); continue; }
    const v = whiteResult(res);
    if (v == null || v === -1) { bad.push(`${line} — result not read`); continue; }
    boards.push({ w: pidOf(wm.i), b: pidOf(bm.i), res: v, kind: 'game' });
    used.set(wm.i, 1); used.set(bm.i, 1);
  }
  return { boards, bad };
}

function previewParse() {
  const r = LIVE.round;
  const { boards, bad } = parseRound($('#live-paste').value);
  LIVE.parsed = boards; LIVE.parsedBad = bad;
  const games = boards.filter((b) => b.kind === 'game').length;
  const onBoards = new Set(boards.filter((b) => b.kind === 'game').flatMap((b) => [b.w, b.b])).size;
  const unpaired = N - onBoards;
  const auto = $('#live-auto-bye').checked;
  const gap = r > 1 && !roundOf(r - 1).length ? `<p class="hint warn">Round ${r - 1} has no results yet. The forecast
    assumes the rounds before round ${r} are finished.</p>` : '';
  $('#live-parse-out').innerHTML = `${gap}
    <p class="hint" style="margin-top:8px">${games} board${games === 1 ? '' : 's'} read, ${boards.length - games} bye or withdrawal line${boards.length - games === 1 ? '' : 's'}, ${bad.length} line${bad.length === 1 ? '' : 's'} not read.${auto && games ? ` ${unpaired} player${unpaired === 1 ? '' : 's'} without a game get a full-point bye.` : ''}</p>
    ${bad.length ? `<div class="badlines">${bad.slice(0, 12).map((x) => `<div>${esc(x)}</div>`).join('')}</div>` : ''}`;
  $('#live-save').disabled = !games && !boards.some((b) => b.kind !== 'game');
}

function commitParse() {
  if (!LIVE.parsed) return;
  const r = LIVE.round;
  const boards = LIVE.parsed.slice();
  const games = boards.filter((b) => b.kind === 'game').length;
  const auto = $('#live-auto-bye').checked && games >= Math.floor(N / 2);
  let list = boards;
  if (auto) {
    const paired = new Set(boards.filter((b) => b.kind === 'game').flatMap((b) => [b.w, b.b]));
    const keep = new Map(boards.filter((b) => b.kind !== 'game').map((b) => [b.w, b]));
    list = boards.filter((b) => b.kind === 'game');
    for (let i = 0; i < N; i++) {
      const pid = pidOf(i);
      if (paired.has(pid)) continue;
      list.push(keep.get(pid) || { w: pid, b: null, res: 1, kind: 'bye' });
    }
  }
  LIVE.parsed = null;
  $('#live-paste').value = '';
  $('#live-parse-out').innerHTML = '';
  $('#live-save').disabled = true;
  postRound(r, list);
}

/* ------------------------------------------------------- state of the event */
function buildLiveState() {
  const score0 = new Float64Array(N);
  // how far each player has played from the rating line, in expected points
  const perf = new Float64Array(N);
  // the real games played so far: [white index, black index, white score]
  const games = [];
  const wc0 = new Uint8Array(N), bc0 = new Uint8Array(N);
  const hist0 = new Int8Array(N * DATA.meta.rounds).fill(-1);
  const played0 = new Set();
  const out = new Uint8Array(N), hadBye0 = new Uint8Array(N);
  const roundsPlayed = [];
  for (let r = 1; r <= DATA.meta.rounds; r++) {
    const list = roundOf(r);
    if (!list.length) break;
    // a round counts only when every board of it has a result. A round that is
    // still being played leaves the forecast on the last finished round.
    if (list.some((b) => b.res == null)) break;
    const seen = new Set();
    for (const b of list) {
      const wi = PID_MAP.get(b.w);
      if (wi == null) continue;
      seen.add(b.w);
      if (b.kind === 'out') { out[wi] = 1; hadBye0[wi] = 1; continue; }
      if (b.kind === 'bye') { score0[wi] += b.res; hadBye0[wi] = 1; continue; }
      // A forfeit gives the point, but no game was played: no form update,
      // no color count, and the two players are not marked as having met.
      if (b.kind === 'forfeit') {
        const bi = PID_MAP.get(b.b);
        score0[wi] += b.res;
        if (bi != null) score0[bi] += 1 - b.res;
        if (b.b) seen.add(b.b);
        continue;
      }
      const bi = PID_MAP.get(b.b);
      if (bi == null) continue;
      seen.add(b.b);
      score0[wi] += b.res;
      score0[bi] += 1 - b.res;
      games.push([wi, bi, b.res]);
      const ewi = 1 / (1 + Math.pow(10, (P[bi].rating - P[wi].rating) / 400));
      perf[wi] += b.res - ewi;
      perf[bi] += (1 - b.res) - (1 - ewi);
      wc0[wi]++; bc0[bi]++;
      hist0[wi * DATA.meta.rounds + r - 1] = 1;
      hist0[bi * DATA.meta.rounds + r - 1] = 2;
      played0.add(Math.min(wi, bi) * N + Math.max(wi, bi));
    }
    // a player the official list does not pair takes the odd-man full-point bye
    for (let i = 0; i < N; i++) {
      if (out[i] || seen.has(pidOf(i))) continue;
      score0[i] += 1;
      hadBye0[i] = 1;
    }
    roundsPlayed.push(r);
  }
  return { score0, wc0, bc0, hist0, played0, out, hadBye0, roundsPlayed, perf, games };
}

function preExpectAfter(p, r) {
  // The model's pre-event average is the baseline. The stored per-round
  // opponents cover only a few percent of the field in the late rounds, so
  // they are not used to build the baseline.
  const rounds = DATA.meta.rounds || 7;
  return (p.avg || 0) * r / rounds;
}

// Posterior strength from the real games played so far.
// Player strength starts at rating + priorBias with spread formSd[i]
// (360 for unrated). A school (team) with 3 or more players gets one
// shared shift with spread 90. Newton steps alternate between players
// and schools until stable. Returns trendBias = strength - rating.
function computePosteriorBias(st, priorBias) {
  const fallback = Float64Array.from(P, (p, i) => priorBias[i] + 60 * (st.perf ? st.perf[i] : 0));
  const games = st.games || [];
  if (!games.length) return fallback;
  const sigma0 = Float64Array.from(P, (p) => (p.estimated ? 360 : Math.max(160, 340 - 0.14 * p.rating)));
  const mu = Float64Array.from(P, (p, i) => p.rating + priorBias[i]);
  const teamNames = [];
  const tCount = new Map();
  for (const p of P) if (p.team) tCount.set(p.team, (tCount.get(p.team) || 0) + 1);
  for (const [t, c] of tCount) if (c >= 3) teamNames.push(t);
  const tIdx = new Map(teamNames.map((t, k) => [t, k]));
  const ti = P.map((p) => (tIdx.has(p.team) ? tIdx.get(p.team) : -1));
  const teamShift = new Float64Array(teamNames.length);
  const SIGMA_TEAM = 90;
  const K = Math.LN10 / 400;
  const eff = (i) => mu[i] + (ti[i] >= 0 ? teamShift[ti[i]] : 0);
  for (let iter = 0; iter < 60; iter++) {
    const grad = new Float64Array(N);
    const hess = new Float64Array(N);
    for (let i = 0; i < N; i++) {
      grad[i] = -(mu[i] - (P[i].rating + priorBias[i])) / (sigma0[i] * sigma0[i]);
      hess[i] = -1 / (sigma0[i] * sigma0[i]);
    }
    for (const [w, b, s] of games) {
      const ew = 1 / (1 + Math.exp(-K * (eff(w) - eff(b))));
      grad[w] += (s - ew) * K;
      grad[b] += ((1 - s) - (1 - ew)) * K;
      const info = ew * (1 - ew) * K * K;
      hess[w] -= info;
      hess[b] -= info;
    }
    let maxd = 0;
    for (let i = 0; i < N; i++) {
      if (!hess[i]) continue;
      const d = -grad[i] / hess[i];
      mu[i] += d;
      if (Math.abs(d) > maxd) maxd = Math.abs(d);
    }
    if (teamNames.length) {
      const tg = new Float64Array(teamNames.length);
      const th = new Float64Array(teamNames.length);
      for (let t = 0; t < teamNames.length; t++) {
        tg[t] = -teamShift[t] / (SIGMA_TEAM * SIGMA_TEAM);
        th[t] = -1 / (SIGMA_TEAM * SIGMA_TEAM);
      }
      for (const [w, b, s] of games) {
        const ew = 1 / (1 + Math.exp(-K * (eff(w) - eff(b))));
        const info = ew * (1 - ew) * K * K;
        if (ti[w] >= 0) { tg[ti[w]] += (s - ew) * K; th[ti[w]] -= info; }
        if (ti[b] >= 0) { tg[ti[b]] += ((1 - s) - (1 - ew)) * K; th[ti[b]] -= info; }
      }
      for (let t = 0; t < teamNames.length; t++) {
        if (!th[t]) continue;
        const d = -tg[t] / th[t];
        teamShift[t] += d;
        if (Math.abs(d) > maxd) maxd = Math.abs(d);
      }
    }
    if (maxd < 0.01) break;
  }
  const out = Float64Array.from(P, (p, i) => eff(i) - p.rating);
  for (let i = 0; i < N; i++) if (!Number.isFinite(out[i])) out[i] = fallback[i];
  return out;
}

function buildLiveCfg(st) {
  const fit = DATA.meta.fit;
  const rating = Float64Array.from(P, (p) => p.rating);
  const unrated = Uint8Array.from(P, (p) => (p.estimated ? 1 : 0));
  const order = Array.from({ length: N }, (_, i) => i)
    .sort((a, b) => (unrated[a] - unrated[b]) || (rating[b] - rating[a]) || a - b);
  const pno = new Int32Array(N);
  order.forEach((i, k) => { pno[i] = k; });

  // smooth form spread: no step at 800 or 1200
  const formSd = Float64Array.from(P, (p) => (p.estimated ? 360
    : Math.max(160, 340 - 0.14 * p.rating)));
  // Prior strength for every player: rating plus the small pre-event
  // bias from the organizer projection and last year (the old trendBias
  // without the live part). Estimated (unrated) players start at their
  // estimated rating with no bias, and the real games move them too.
  const priorBias = Float64Array.from(P, (p) => {
    if (p.estimated) return 0;
    // the organizer expects more than the rating line: plus, not minus
    let b = 0.25 * ((fit.intercept + fit.slope * p.proj) - p.rating);
    if (p.lastYear && Number.isFinite(p.lastYear.pts)) {
      // a large rating jump since last year washes the old score out
      const jump = p.lastYear.rating ? p.rating - p.lastYear.rating : 0;
      const shrink = jump > 100 ? Math.max(0, 1 - (jump - 100) / 300) : 1;
      b += Math.max(-60, Math.min(60, (p.lastYear.pts - 3.5) * 25)) * shrink;
    }
    return b;
  });

  // Posterior strength from the real games. Each player has a strength
  // near the prior; each school with 3+ players also has one shared
  // shift (prior spread 90 points). One Newton step per player and per
  // school, repeated to a stable point. This replaces the old flat rule
  // (+60 points per point of surprise, nothing for unrated players),
  // which under-read who had really under-performed.
  // trendBias for the engine = posterior strength - rating.
  const trendBias = computePosteriorBias(st, priorBias);

  const groups = new Map();
  for (let i = 0; i < N; i++) {
    const t = P[i].team;
    if (!t) continue;
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(i);
  }
  const mateSet = new Set();
  for (const [, idxs] of groups) {
    for (let x = 0; x < idxs.length; x++) {
      for (let y = x + 1; y < idxs.length; y++) mateSet.add(Math.min(idxs[x], idxs[y]) * N + Math.max(idxs[x], idxs[y]));
    }
  }
  const teams = [...groups.entries()].filter(([, v]) => v.length >= 2)
    .map(([name, idxs]) => ({ name, idxs: Int32Array.from(idxs.sort((a, b) => b - a)) }));

  const classes = DATA.prizes.classes || [];
  const classOf = new Int8Array(N).fill(-1);
  for (let i = 0; i < N; i++) {
    const c = P[i].class;
    if (c) { const k = classes.indexOf(c); if (k >= 0) classOf[i] = k; }
  }
  const zeroRounds = Array.from({ length: N }, (_, i) => P[i].zeroRounds || []);
  const halfByes = Uint8Array.from(P, (p) => p.halfByes || 0);
  const halfByeRounds = Array.from({ length: N }, (_, i) => P[i].halfByeRounds || []);

  // Past opponents for tiebreaks (-1 none, n forfeit, index otherwise).
  // A forfeit is not a played pair, but it still fills one tiebreak slot
  // with 0.5, the way US Chess counts a win with no game.
  const opp0 = new Int32Array(N * DATA.meta.rounds).fill(-1);
  for (const r of st.roundsPlayed) {
    for (const b of roundOf(r)) {
      const a = PID_MAP.get(b.w), c = PID_MAP.get(b.b);
      if (a == null) continue;
      if (b.kind === 'forfeit') { opp0[a * DATA.meta.rounds + r - 1] = N; if (c != null) opp0[c * DATA.meta.rounds + r - 1] = N; }
      else if (b.kind === 'game' && c != null) { opp0[a * DATA.meta.rounds + r - 1] = c; opp0[c * DATA.meta.rounds + r - 1] = a; }
    }
  }

  let last = 0;
  for (const r of st.roundsPlayed) last = Math.max(last, r);

  // A posted next round can also mark a withdrawal ("out"): the player keeps
  // the current score and does not take part in the rest of the forecast.
  for (const b of pubRound(last + 1)) {
    if (b.kind !== 'out') continue;
    const i = PID_MAP.get(b.w);
    if (i != null) { st.out[i] = 1; st.hadBye0[i] = 1; }
  }

  // The pairings of the next round are often up before the games are played.
  // The simulation then starts from those exact boards, not from a guess.
  const fixed = [];
  for (const b of pubRound(last + 1)) {
    if (b.kind !== 'game' || b.res != null) continue;
    const a = PID_MAP.get(b.w), c = PID_MAP.get(b.b);
    if (a == null || c == null) continue;
    fixed.push([a, c, a]);
  }

  return {
    n: N, rating, pno, formSd, trendBias, halfByes, halfByeRounds, zeroRounds, unrated,
    out: st.out, hadBye0: st.hadBye0, score0: st.score0, wc0: st.wc0, bc0: st.bc0,
        hist0: st.hist0, played0: st.played0, opp0, classOf, nClass: classes.length,
    teams, medalPlaces: DATA.prizes.medalPlaces, teamTrophies: DATA.prizes.teamTrophies,
    fromRound: last + 1,
    // A posted next round also keeps its forfeit boards: nobody plays them,
    // so the simulation must not invent a game for those two players. Each
    // entry is [white, black, winner].
    fixed,
    forfeitBoards: pubRound(last + 1).filter((b) => b.kind === 'forfeit' && b.res != null)
      .map((b) => {
        const a = PID_MAP.get(b.w), c = PID_MAP.get(b.b);
        return a == null || c == null ? null : [a, c, b.res === 1 ? a : c];
      }).filter(Boolean),
    forfeits: [...new Set(pubRound(last + 1).filter((b) => b.kind === 'forfeit')
      .flatMap((b) => [PID_MAP.get(b.w), PID_MAP.get(b.b)]).filter((v) => v != null))],
    mates: (a, b) => mateSet.has(Math.min(a, b) * N + Math.max(a, b)),
  };
}

function rebuildLive() {
  LIVE.state = buildLiveState();
  const cfg = buildLiveCfg(LIVE.state);
  if (!LIVE.state.roundsPlayed.length && !cfg.fixed.length) {
    LIVE.sim = null; LIVE.progress = 0; LIVE.cfg = null;
    renderStatus(); renderLiveOut();
    return;
  }
  LIVE.cfg = cfg;
  LIVE.sim = null;
  LIVE.progress = 0;
  renderStatus();
  renderLiveOut();
  const total = cfg.fromRound > DATA.meta.rounds ? 1 : LIVE.runs;
  const chunk = total > 500 ? 250 : total;
  let acc = null, done = 0;
  const step = () => {
    if (LIVE.cfg !== cfg) return;
    acc = LiveSim.merge(acc, LiveSim.simulate(cfg, { runs: Math.min(chunk, total - done), seed: 9001 + done * 17 }));
    done += chunk;
    if (done < total) {
      LIVE.progress = done / total;
      renderStatus();
      setTimeout(step, 0);
    } else {
      LIVE.sim = acc;
      LIVE.progress = 1;
      renderStatus();
      renderLiveOut();
    }
  };
  setTimeout(step, 0);
}

/* ------------------------------------------------------ the live dashboard */
function strip(pid, n) {
  let s = '';
  for (let r = 1; r <= n; r++) {
    let ch = '·';
    for (const b of roundOf(r)) {
      if (b.kind === 'game' && (b.w === pid || b.b === pid)) {
        const mine = b.w === pid ? b.res : 1 - b.res;
        ch = mine === 1 ? 'W' : mine === 0 ? 'L' : 'D';
        break;
      }
      if (b.kind === 'forfeit' && (b.w === pid || b.b === pid)) {
        const mine = b.w === pid ? b.res : 1 - b.res;
        ch = mine === 1 ? 'x' : 'f';
        break;
      }
      if (b.w === pid && b.kind === 'bye') ch = b.res === 1 ? 'B' : b.res === 0.5 ? 'h' : 'z';
      if (b.w === pid && b.kind === 'out') ch = 'O';
    }
    s += `<i class="rc r${ch}" title="Round ${r}: ${ch === '·' ? 'no result' : ch === 'x' ? 'win by forfeit, 1 point' : ch === 'f' ? 'loss by forfeit, 0 points' : ch === 'B' ? 'bye, 1 point' : ch === 'h' ? 'bye, ½ point' : ch === 'z' ? 'bye, 0 points' : ch === 'O' ? 'withdrawn' : ch === 'W' ? 'win' : ch === 'D' ? 'draw' : 'loss'}">${ch}</i>`;
    s += '';
  }
  return s;
}

function liveRows() {
  const st = LIVE.state, sim = LIVE.sim;
  const runs = sim ? sim.runs : 0;
  const rDone = st && st.roundsPlayed.length ? Math.max(...st.roundsPlayed) : 0;
  const rows = [];
  for (let i = 0; i < N; i++) {
    const p = P[i];
    // Before the event: what the model expected after the finished rounds
    // (exp), and for the whole event (preFinal). The gap to expectation is
    // the signed points difference (delta), shown as + or -.
    const exp = preExpectAfter(p, rDone);
    const preFinal = p.avg;
    const final = sim ? sim.sum[i] / runs : p.avg;
    // Still to play: the rounds left. A withdrawn player has none left
    // and will score no more.
    const left = st.out[i] ? 0 : DATA.meta.rounds - rDone;
    rows.push({
      i, p, pts: st.score0[i], exp,
      delta: st.score0[i] - exp,
      final, preFinal, left,
      toPlay: Math.max(0, final - st.score0[i]),
      medal: sim ? sim.medal[i] / runs : p.pMedal,
      first: sim ? sim.first[i] / runs : p.pFirst,
      place: sim ? sim.place[i] / runs : p.avgPlace,
      cls: sim ? sim.clsMedal[i] / runs : p.pClass,
    });
  }
  rows.sort((a, b) => b.pts - a.pts || b.final - a.final);
  rows.forEach((r, k) => { r.rank = k + 1; });
  return { rows, rDone, runs };
}

function renderLiveOut() {
  const el = $('#live-out');
  if (!LIVE.sim && (!LIVE.state || !LIVE.state.roundsPlayed.length)) {
    el.innerHTML = `<section class="panel body-pad" style="margin-top:18px">
      <h2>No results yet</h2>
      <p class="hint">Paste the boards and results of round 1 above. The other tabs show the model before the event;
        this tab becomes the forecast for the real event after the first result.</p></section>`;
    return;
  }
  if (!LIVE.sim) {
    el.innerHTML = `<section class="panel body-pad" style="margin-top:18px">
      <h2>Playing the rest of the event from the real standings…</h2>
      <p class="hint">${LIVE.progress ? Math.round(LIVE.progress * 100) + '%' : ''}</p></section>`;
    return;
  }
  const { rows, rDone, runs } = liveRows();
  const sim = LIVE.sim;
  const total = DATA.meta.rounds;
  const next = LIVE.cfg ? LIVE.cfg.fromRound : total + 1;
  const P2 = (x) => (x > 0 && x < 1
    ? `${pct(x)}<span class="pm">±${(1.96 * Math.sqrt(x * (1 - x) / runs) * 100).toFixed(1)}</span>` : pct(x));
  const q = norm(LIVE.find);
  const keep = (r) => !q || norm(r.p.name).includes(q) || (r.p.team && norm(r.p.team).includes(q));
  const wasTyping = document.activeElement && document.activeElement.id === 'live-find';

  const stand = rows.filter(keep).slice(0, 25);  const standRows = stand.map((r) => `<tr class="clickable" data-player="${r.i}">
    <td class="num muted">${r.rank}</td>
    <td><div class="who"><span>${esc(r.p.name)}</span><span class="s">${esc(r.p.team || 'no team')} · ${r.p.estimated ? '≈' : ''}${r.p.rating}</span></div></td>
    <td class="res-strip">${strip(pidOf(r.i), total)}</td>
    <td class="num mono"><b>${r.pts.toFixed(1)}</b></td>
    <td class="num mono muted">${r.exp.toFixed(1)}</td>
    <td class="num mono ${r.delta > 0.05 ? 'good' : r.delta < -0.05 ? 'bad' : 'muted'}">${r.delta > 0 ? '+' : ''}${r.delta.toFixed(1)}</td>
    <td class="num mono muted">${r.left}</td>
    <td class="num mono">${r.toPlay.toFixed(2)}</td>
    <td class="num mono">${r.final.toFixed(2)}</td>
    <td class="num mono">${P2(r.medal)}</td>
    <td class="num mono muted">${P2(r.first)}</td>
  </tr>`).join('');

  const over = [...rows].sort((a, b) => b.delta - a.delta).filter((r) => r.delta > 0.02).slice(0, 8);
  const under = [...rows].sort((a, b) => a.delta - b.delta).filter((r) => r.delta < -0.02).slice(0, 8);
  const deltaRow = (r) => `<tr class="clickable" data-player="${r.i}">
    <td><div class="who"><span>${esc(r.p.name)}</span><span class="s">${esc(r.p.team || 'no team')} · ${esc(r.p.class || 'no class')}</span></div></td>
    <td class="res-strip">${strip(pidOf(r.i), total)}</td>
    <td class="num mono">${r.pts.toFixed(1)}</td>
    <td class="num mono muted">${r.exp.toFixed(1)}</td>
    <td class="num mono ${r.delta > 0 ? 'good' : 'bad'}">${r.delta > 0 ? '+' : ''}${r.delta.toFixed(1)}</td>
    <td class="num mono">${r.left}</td>
    <td class="num mono muted">${r.toPlay.toFixed(2)}</td>
    <td class="num mono">${r.final.toFixed(2)}</td>
  </tr>`;

  const teams = LIVE.cfg.teams.map((t, ti) => {
    const rowByI = new Map(rows.map((r) => [r.i, r]));
    const vals = Array.from(t.idxs).map((i) => LIVE.state.score0[i]).sort((a, b) => b - a);
    const exps = Array.from(t.idxs).map((i) => preExpectAfter(P[i], rDone)).sort((a, b) => b - a);
    const now = vals.slice(0, 3).reduce((a, b) => a + b, 0);
    const exp = exps.slice(0, 3).reduce((a, b) => a + b, 0);
    const before = teamPrizeByName.get(t.name);
    const preFinals = [...t.idxs].sort((a, b) => P[b].avg - P[a].avg).slice(0, 3);
    const preFinal = preFinals.reduce((a, i) => a + P[i].avg, 0);
    const leftNow = [...t.idxs].sort((a, b) => LIVE.state.score0[b] - LIVE.state.score0[a])
      .filter((i) => !LIVE.state.out[i]).slice(0, 3);
    const idxsLeft = leftNow.length ? Math.max(...leftNow.map((i) => rowByI.get(i).left)) : 0;
    const toPlay = leftNow.reduce((a, i) => a + rowByI.get(i).toPlay, 0);
    const expFinal = leftNow.reduce((a, i) => a + rowByI.get(i).final, 0)
      + [...t.idxs].filter((i) => LIVE.state.out[i]).reduce((a, i) => a + LIVE.state.score0[i], 0);
    return {
      ti, name: t.name, n: t.idxs.length, now, exp, delta: now - exp,
      left: idxsLeft, toPlay, expFinal, preFinal,
      trophy: sim.teamTrophy[ti] / runs,
      trophyBefore: before ? before.pTrophy : null,
      first: sim.teamFirst[ti] / runs,
      rank: sim.teamRank[ti] / runs,
    };
  }).sort((a, b) => b.now - a.now || b.trophy - a.trophy);

  const teamRows = teams.slice(0, 20).map((t, k) => `<tr>
    <td class="num muted">${k + 1}</td>
    <td><div class="who"><span>${esc(t.name)}</span><span class="s">${t.n} players</span></div></td>
    <td class="num mono"><b>${t.now.toFixed(1)}</b></td>
    <td class="num mono muted">${t.exp.toFixed(1)}</td>
    <td class="num mono ${t.delta > 0.05 ? 'good' : t.delta < -0.05 ? 'bad' : 'muted'}">${t.delta > 0 ? '+' : ''}${t.delta.toFixed(1)}</td>
    <td class="num mono muted">${t.left}</td>
    <td class="num mono">${t.toPlay.toFixed(2)}</td>
    <td class="num mono">${t.expFinal.toFixed(2)}</td>
    <td class="num mono muted">${t.preFinal.toFixed(1)}</td>
    <td class="num mono"><b>${P2(t.trophy)}</b></td>
    <td class="num mono muted">${t.trophyBefore == null ? '—' : pct(t.trophyBefore)}</td>
    <td class="num mono muted">${t.rank.toFixed(1)}</td>
  </tr>`).join('');

  let nextHtml = '';
  if (next <= total) {
    const nextRows = [...rows].sort((a, b) => b.final - a.final || b.pts - a.pts).filter(keep).slice(0, 25).map((r) => {
      const mp = sim.nextOpp[r.i];
      let best = -1, bestC = 0;
      for (const [o, v] of mp) if (v.c > bestC) { bestC = v.c; best = o; }
      const opp = best >= 0 ? P[best] : null;
      const chance = bestC / runs;
      return `<tr class="clickable" data-player="${r.i}">
        <td><div class="who"><span>${esc(r.p.name)}</span><span class="s">${r.pts.toFixed(1)} points</span></div></td>
        <td>${opp ? `<div class="who"><span>${esc(opp.name)}</span><span class="s">${opp.estimated ? '≈' : ''}${opp.rating} · ${esc(opp.team || 'no team')}</span></div>` : '<span class="muted">bye</span>'}</td>
        <td class="num mono">${opp ? pct(chance, 0) : '—'}</td>
        <td class="num mono">${pct(sim.nextW[r.i] / runs, 0)} / ${pct(sim.nextD[r.i] / runs, 0)} / ${pct(sim.nextL[r.i] / runs, 0)}</td>
        <td class="num mono"><b>${(sim.nextPts[r.i] / runs).toFixed(2)}</b></td>
      </tr>`;
    }).join('');
    const publishedNext = LIVE.cfg && LIVE.cfg.fixed.length > 0;
    nextHtml = `<section class="panel body-pad" style="margin-top:18px">
      <h2>${publishedNext ? `Round ${next} — the posted pairings` : `Round ${next} — who each player is likely to meet`}</h2>
      <p class="hint" style="margin-top:-6px">${publishedNext
        ? `The organizers have posted the round ${next} pairings, so every player meets the posted opponent.
          Win, draw and loss are per game over ${runs.toLocaleString()} runs from those boards.`
        : `The pairings of round ${next} are not known yet, so the model plays them
          from the real standings. The opponent is the one that comes up most often in ${runs.toLocaleString()} runs,
          with the chance to meet that round. Win, draw and loss are per game.`}</p>
      <table><thead><tr><th>Player</th><th>Most likely opponent</th><th class="num">Chance to meet</th>
        <th class="num">Win / draw / loss</th><th class="num">Exp. points</th></tr></thead>
        <tbody>${nextRows}</tbody></table></section>`;
  }

  const medalRows = [...rows].sort((a, b) => b.medal - a.medal).slice(0, 12).map((r) => `<tr class="clickable" data-player="${r.i}">
    <td><div class="who"><span>${esc(r.p.name)}</span><span class="s">${esc(r.p.team || 'no team')}</span></div></td>
    <td class="res-strip">${strip(pidOf(r.i), total)}</td>
    <td class="num mono">${r.pts.toFixed(1)}</td>
    <td class="num mono"><b>${P2(r.medal)}</b></td>
    <td class="num mono muted">${r.p.class ? P2(r.cls) : '—'}</td>
    <td class="num mono muted">${P2(r.first)}</td>
  </tr>`).join('');

  const winScore = sim.winScore.reduce((best, c, k) => (c > sim.winScore[best] ? k : best), 0);
  const cutScore = sim.cutScore.reduce((best, c, k) => (c > sim.cutScore[best] ? k : best), 0);
  const medals = rows.reduce((a, r) => a + r.medal, 0);

  el.innerHTML = `<section class="panel body-pad" style="margin-top:18px">
      <div class="live-head">
        <div>
          <h2>Where the event stands</h2>
          <p class="hint" style="margin-top:-6px">${rDone} of ${total} rounds finished. ${total - rDone} rounds are left to play.
            Rounds 1 to ${rDone} use the real results. Rounds ${rDone + 1} to ${total} are played ${runs.toLocaleString()} times.
            This page checks for new official results every minute. When a new round is posted, rounds 1 to ${rDone + 1} use the real results and only the rounds after that are played again.</p>
          <p class="hint" style="margin-top:-6px">How to read this table:
            <b>Points so far</b> is the real score after ${rDone} rounds.
            <b>Expected so far</b> is what the model expected the player to score in those ${rDone} rounds.
            <b>Gap</b> is points so far minus expected so far, in points, with a + or - sign. A plus means the player is ahead.
            <b>Rounds left</b> is the rounds still to play.
            <b>Expected in rounds left</b> is what the model now expects the player to score in those rounds.
            <b>Expected final</b> is points so far plus expected in rounds left. It is a mean over ${runs.toLocaleString()} runs, so it can show two decimals.</p>
        </div>
        <input id="live-find" type="search" class="live-find" placeholder="Find a player or school…" value="${esc(LIVE.find)}">
      </div>
      <table><thead><tr><th class="num">#</th><th>Player</th><th class="col-res">Results</th><th class="num">Points<br>so far</th>
        <th class="num">Expected<br>so far</th><th class="num">Gap</th><th class="num">Rounds<br>left</th><th class="num">Expected in<br>rounds left</th><th class="num">Expected<br>final</th><th class="num">Medal</th><th class="num">1st</th></tr></thead>
        <tbody>${standRows || '<tr><td colspan="11" class="empty">No player matches that search.</td></tr>'}</tbody></table>
    </section>

    <div class="cols2" style="margin-top:18px">
      <section class="panel body-pad">
        <h3>Beating the model</h3>
        <p class="hint" style="margin-top:-6px">Ahead of the pre-event expectation after ${rDone} rounds.</p>
        <table><thead><tr><th>Player</th><th class="col-res">Results</th><th class="num">Points<br>so far</th><th class="num">Expected<br>so far</th><th class="num">Gap (+)</th><th class="num">Rounds<br>left</th><th class="num">Expected in<br>rounds left</th><th class="num">Expected<br>final</th></tr></thead>
          <tbody>${over.map(deltaRow).join('') || '<tr><td colspan="8" class="empty">Nobody is ahead of the model.</td></tr>'}</tbody></table>
      </section>
      <section class="panel body-pad">
        <h3>Below the model</h3>
        <p class="hint" style="margin-top:-6px">Behind the pre-event expectation after ${rDone} rounds.</p>
        <table><thead><tr><th>Player</th><th class="col-res">Results</th><th class="num">Points<br>so far</th><th class="num">Expected<br>so far</th><th class="num">Gap (−)</th><th class="num">Rounds<br>left</th><th class="num">Expected in<br>rounds left</th><th class="num">Expected<br>final</th></tr></thead>
          <tbody>${under.map(deltaRow).join('') || '<tr><td colspan="8" class="empty">Nobody is behind the model.</td></tr>'}</tbody></table>
      </section>
    </div>

    <section class="panel body-pad" style="margin-top:18px">
      <h2>Teams now — top 3 players count</h2>
      <p class="hint" style="margin-top:-6px">Team score is the three best scores of that school so far.
        <b>Expected so far</b> is the top-3 expectation before the event.
        <b>Gap</b> is now minus expected so far, in points.
        <b>Expected final</b> is the top-3 current scores plus what the model now expects in the rounds left.
        <b>Pre-event final</b> is the expected top-3 total for the whole event, before round 1.
        “Trophy before” is its chance of a team trophy before the event; “now” is the chance from the real standings.</p>
      <table><thead><tr><th class="num">#</th><th>School</th><th class="num">Top 3<br>now</th>
        <th class="num">Expected<br>so far</th><th class="num">Gap</th><th class="num">Rounds<br>left</th><th class="num">Expected in<br>rounds left</th><th class="num">Expected<br>final</th><th class="num">Pre-event<br>final</th><th class="num">Trophy<br>now</th>
        <th class="num">Trophy<br>before</th><th class="num">Avg. place</th></tr></thead>
        <tbody>${teamRows}</tbody></table>
    </section>

    ${nextHtml}

    <section class="panel body-pad" style="margin-top:18px">
      <h2>Prizes from here</h2>
      <div class="live-kpis">
        <div class="kpi"><div class="k">Likely winning score</div><div class="v">${winScore / 2}</div></div>
        <div class="kpi"><div class="k">Likely last medal score</div><div class="v">${cutScore / 2}</div></div>
        <div class="kpi"><div class="k">Medals given</div><div class="v">${medals.toFixed(0)}</div></div>
        <div class="kpi"><div class="k">Players still on 0</div><div class="v">${rows.filter((r) => r.pts === 0).length}</div></div>
      </div>
      <table style="margin-top:12px"><thead><tr><th>Player</th><th class="col-res">Results</th><th class="num">Points</th>
        <th class="num">Medal now</th><th class="num">Class medal</th><th class="num">1st now</th></tr></thead>
        <tbody>${medalRows}</tbody></table>
    </section>`;

  // keep the caret in the search box while the table redraws
  const find = $('#live-find');
  if (find && wasTyping) {
    find.focus();
    find.setSelectionRange(find.value.length, find.value.length);
  }
}

/* ----------------------------------------------------------------- prizes */
function renderCuts() {
  const el = $('#prize-cuts');
  if (!el) return;
  const cut = Math.min(DATA.prizes.medalPlaces, N);
  const win = new Array(R2).fill(0);
  const edge = new Array(R2).fill(0);
  for (let s = 0; s < DSIMS; s++) {
    const row = [];
    for (let i = 0; i < N; i++) row.push(SC[s * N + i]);
    row.sort((a, b) => b - a);
    win[row[0]]++;
    edge[row[cut - 1]]++;
  }
  const top = (arr) => Array.from(arr, (c, k) => [k / 2, c / DSIMS])
    .filter(([, x]) => x >= 0.01).sort((a, b) => b[1] - a[1]).slice(0, 4)
    .map(([s, x]) => `${s} points (${pct(x, 0)})`).join(', ');
  el.innerHTML = `<h2>What score the prizes need</h2>
    <p class="hint" style="margin-top:-6px">The score that wins the section, and the score that takes the last place medal,
      counted over ${DSIMS.toLocaleString()} stored runs. This shows the spread at the top of the standings.</p>
    <div class="kpis">
      <div class="kpi"><div class="k">Score for 1st place</div><div class="v" style="font-size:20px">${top(win)}</div></div>
      <div class="kpi"><div class="k">Score for the last place medal</div><div class="v" style="font-size:20px">${top(edge)}</div></div>
      <div class="kpi"><div class="k">Tiebreak decides</div><div class="v" style="font-size:20px">${pct(DATA.meta.classTiebreak || 0, 0)}</div>
        <div class="k" style="text-transform:none;letter-spacing:0">of class prize races</div></div>
    </div>`;
}

function renderPrizes() {
  renderCuts();
  const pr = DATA.prizes || { medalPlaces: 25, teamTrophies: 10, classes: [] };
  const teams = DATA.teamPrizes || [];

  const medal = [...P].filter((p) => p.pMedal > 0).sort((a, b) => b.pMedal - a.pMedal || b.avg - a.avg);
  const expectedMedals = P.reduce((a, p) => a + p.pMedal, 0);

  $('#prize-medals').innerHTML = `
    <h2>Individual medals — top ${pr.medalPlaces}, plus ties for ${pr.medalPlaces}th</h2>
    <p class="hint" style="margin-top:-6px">Chance to win a place medal. A player tied with ${pr.medalPlaces}th place also gets one,
      so about ${expectedMedals.toFixed(0)} medals are given in this section each run. The ± is the 95% sampling error.</p>
    <table>
      <thead><tr><th class="num">#</th><th>Player</th><th class="num">Rating</th>
        <th class="num">Expected points</th><th class="num">Medal chance</th><th class="num">Class medal</th></tr></thead>
      <tbody>${medal.slice(0, 40).map((p, k) => `<tr class="clickable" data-player="${p.i}">
        <td class="num muted">${k + 1}</td>
        <td><div class="who"><span>${esc(p.name)}</span><span class="s">${p.team ? esc(p.team) : 'no team'}</span></div></td>
        <td class="num mono">${p.estimated ? '≈' : ''}${p.rating}</td>
        <td class="num mono">${fmtPts(p.avg)}</td>
        <td class="num mono"><b>${pctB(p.pMedal)}</b></td>
        <td class="num mono muted">${p.class ? pct(p.pClass) : '—'}</td></tr>`).join('')}</tbody>
    </table>`;

  $('#prize-classes').innerHTML = pr.classes.map((cname) => {
    const list = P.filter((p) => p.class === cname).sort((a, b) => b.pClass - a.pClass || b.avg - a.avg);
    return `<section class="panel body-pad">
      <h3>Class ${esc(cname)}</h3>
      <p class="hint" style="margin-top:-6px">${list.length} players. Top three get a class medal.
        Equal scores go to the US Chess tiebreaks.</p>
      <table><thead><tr><th>Player</th><th class="num">Rating</th><th class="num">Class medal</th><th class="num">Class 1st</th></tr></thead>
      <tbody>${list.slice(0, 8).map((p) => `<tr class="clickable" data-player="${p.i}">
        <td>${esc(p.name)}</td><td class="num mono">${p.estimated ? '≈' : ''}${p.rating}</td>
        <td class="num mono"><b>${pct(p.pClass)}</b></td><td class="num mono muted">${pct(p.pClassWin)}</td></tr>`).join('')}</tbody>
      </table></section>`;
  }).join('');

  $('#prize-teams').innerHTML = `
    <h2>Team trophies — top ${pr.teamTrophies}</h2>
    <p class="hint" style="margin-top:-6px">Team score = the three best scores from that school each run.
      Ties go to the team tiebreak (sum of the three scorers' Modified Median).
      ${teams.length} schools have two or more players.</p>
    <table>
      <thead><tr><th class="num">#</th><th>School</th><th class="num">Players</th>
        <th class="num">E[team score]</th><th class="num">Trophy chance</th><th class="num">Team 1st</th></tr></thead>
      <tbody>${teams.slice(0, 25).map((t, k) => `<tr>
        <td class="num muted">${k + 1}</td>
        <td>${esc(t.name)}</td>
        <td class="num mono muted">${t.n}</td>
        <td class="num mono">${fmtPts(t.avg)}</td>
        <td class="num mono"><b>${pct(t.pTrophy)}</b></td>
        <td class="num mono muted">${pct(t.pFirst)}</td></tr>`).join('')}</tbody>
    </table>`;
}

function renderTeamDetail(name) {
  const t = state.teamData.byName.get(name);
  if (!t) return;
  const members = [...t.idxs].sort((a, b) => byIndex.get(b).avg - byIndex.get(a).avg);
  const max = Math.max(...t.dist) || 1;
  const tp = teamPrizeByName.get(name);
  const prizeMembers = new Map((tp?.members || []).map((m) => [m.i, m]));

  const memberRows = members.map((i) => {
    const p = byIndex.get(i);
    const pm = prizeMembers.get(i);
    const share = pm ? pm.inTop3 : t.inTop3.get(i) / DSIMS;
    const counted = members.indexOf(i) < 3;
    const without = pm ? `<td class="num mono ${pm.without < 0.5 ? 'warn' : ''}">${pct(pm.without, 0)}</td>` : '<td class="num mono muted">—</td>';
    return `<tr class="clickable" data-player="${i}">
      <td><div class="who"><span>${esc(p.name)}</span>
        <span class="s">${p.estimated ? '≈' : ''}${p.rating} · ${p.halfByes ? p.halfByes + ' half bye(s)' : 'no requested bye'}${p.zeroRounds.length ? ' · 0pt R' + p.zeroRounds.join(',') : ''}</span></div></td>
      <td class="num mono">${fmtPts(p.avg)}</td>
      <td class="num mono">${pct(share, 0)}</td>
      ${without}
      <td class="num">${counted ? '<span class="badge" style="background:#eef0ff;border-color:#d7d9fb;color:#3730a3">counted</span>' : '<span class="muted">—</span>'}</td>
    </tr>`;
  }).join('');

  const bars = t.dist.map((c, k) => {
    const h = Math.max(0, (c / max) * 100);
    return `<div class="bar" title="${k / 2} pts: ${pct(c / DSIMS)}"><div class="fill" style="height:${h}%"></div></div>`;
  }).join('');
  const labels = t.dist.map((_, k) => (k % 4 === 0 ? `<span>${k / 2}</span>` : '<span></span>')).join('');
  const alt = tp?.altAvg || [];

  const el = $('#team-detail');
  el.classList.remove('hidden');
  el.innerHTML = `
    <div class="dhead">
      <div>
        <h1>${esc(t.name)}</h1>
        <div class="facts">
          <span>${t.idxs.length} players</span>
          <span>Expected top-3 total <b>${fmtPts(t.avg)}</b> / 21${alt.length ? ` <span class="pm">(${fmtPts(Math.min(...alt))}–${fmtPts(Math.max(...alt))})</span>` : ''}</span>
          <span>Chance of best total <b>${pct(t.pFirst)}</b></span>
          ${tp ? `<span>Trophy chance <b>${pct(tp.pTrophy)}</b></span>` : ''}
        </div>
      </div>
    </div>
    <div class="cols2">
      <div class="body-pad">
        <h3>Team total distribution</h3>
        <div class="chart">${bars}</div>
        <div class="x">${labels}</div>
        <p class="hint">The team tiebreak decided the last trophy in ${pct(DATA.meta.teamTiebreak || 0, 0)} of the runs.</p>
      </div>
      <div class="body-pad">
        <h3>Players</h3>
        <table>
          <thead><tr><th>Player</th><th class="num">Exp. pts</th><th class="num">In team top 3</th>
            <th class="num" title="Chance the team still wins a trophy when this player scores no points">Trophy if 0 pts</th><th class="num"></th></tr></thead>
          <tbody>${memberRows}</tbody>
        </table>
        <p class="hint">“Trophy if 0 pts” is the chance the team still reaches the top-${DATA.prizes.teamTrophies} level
          when this player withdraws or misses every round.</p>
      </div>
    </div>`;
}

/* ------------------------------------------------------------- pairings */
// The board list of each round, straight from the official US Chess page.
// Before the event these are the pairings; as the rounds finish they become
// the results.
const PAIR = { round: null, q: '' };
const SOURCE = 'https://uschess.org/results/2026/k12/';

const resText = (b) => {
  if (b.kind === 'bye') return b.res == null ? 'bye' : `bye ${b.res === 1 ? '1' : b.res === 0.5 ? '½' : '0'}`;
  if (b.kind === 'forfeit') return b.res === 1 ? '1-0 (forfeit)' : b.res === 0 ? '0-1 (forfeit)' : 'forfeit';
  if (b.res == null) return '—';
  return b.res === 1 ? '1-0' : b.res === 0 ? '0-1' : '½-½';
};

function pairRounds() {
  const out = [];
  for (let r = 1; r <= DATA.meta.rounds; r++) if (roundOf(r).length) out.push(r);
  return out;
}

function initPairings() {
  const tabs = $('#pair-rounds');
  if (tabs) {
    tabs.addEventListener('click', (e) => {
      const b = e.target.closest('[data-pround]');
      if (!b) return;
      PAIR.round = Number(b.dataset.pround);
      renderPairings();
    });
  }
  const find = $('#pair-find');
  if (find) find.addEventListener('input', (e) => { PAIR.q = e.target.value; renderPairings(); });
  renderPairings();
}

function personCell(pid) {
  const i = PID_MAP ? PID_MAP.get(pid) : null;
  if (i == null) return '<span class="muted">—</span>';
  const p = P[i];
  return `<div class="who"><span>${esc(p.name)}</span>
    <span class="s">${p.estimated ? '≈' : ''}${p.rating}${p.team ? ' · ' + esc(p.team) : ''}</span></div>`;
}

function renderPairings() {
  const el = $('#pair-boards');
  if (!el) return;
  const note = $('#pair-note');
  const when = PUB ? new Date(PUB.fetched).toLocaleString(undefined,
    { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '';
  if (note) {
    note.innerHTML = PUB
      ? `Official boards from the <a href="${SOURCE}" target="_blank" rel="noopener">US Chess results page</a>,
        copied ${esc(when)}. The Live tab adds results and plays the rest of the event from them.`
      : `No official pairings are posted for this section yet.
        <a href="${SOURCE}" target="_blank" rel="noopener">Open the US Chess results page</a>.`;
  }
  const rs = pairRounds();
  if (!rs.length) { $('#pair-rounds').innerHTML = ''; el.innerHTML = ''; return; }
  if (PAIR.round == null || !rs.includes(PAIR.round)) PAIR.round = rs[rs.length - 1];
  const r = PAIR.round;
  const list = roundOf(r);
  $('#pair-rounds').innerHTML = rs.map((x) => `<button class="rtab${x === r ? ' on' : ''}" data-pround="${x}">
    <span>Round ${x}</span><i>${roundOf(x).length}</i></button>`).join('');
  const q = norm(PAIR.q);
  const keep = (b) => {
    if (!q) return true;
    for (const pid of [b.w, b.b]) {
      if (!pid) continue;
      const i = PID_MAP && PID_MAP.get(pid);
      if (i == null) continue;
      if (norm(P[i].name).includes(q) || (P[i].team && norm(P[i].team).includes(q))) return true;
    }
    return false;
  };
  const shown = list.filter(keep);
  const rows = shown.map((b) => `<tr>
    <td class="num muted nowrap">${b.bd == null ? '' : b.bd}</td>
    <td>${personCell(b.w)}</td>
    <td class="num mono">${resText(b)}</td>
    <td>${b.b ? personCell(b.b) : '<span class="muted">' + (b.kind === 'bye' ? 'requested bye' : '—') + '</span>'}</td>
  </tr>`).join('');
  const played = list.filter((b) => b.res != null).length;
  el.innerHTML = `<table><thead><tr><th class="num">Bd</th><th>White</th><th class="num">Result</th><th>Black</th></tr></thead>
    <tbody>${rows || `<tr><td colspan="4" class="empty">${list.length ? 'No player or school matches that search.' : 'The pairings of this round are not posted yet.'}</td></tr>`}</tbody></table>
    <p class="hint">${list.length} boards, ${played} with a result.</p>`;
}

function pairingText(p) {
  const pr = pairingFor(p.i);
  if (!pr) return '';
  if (pr.kind === 'bye') return `<span>Round ${pr.r}: requested bye${pr.res === 0.5 ? ' (½ point)' : ''}</span>`;
  if (pr.kind === 'forfeit') {
    const mine = pr.white ? pr.res : 1 - pr.res;
    return `<span>Round ${pr.r}: ${mine === 1 ? 'won by forfeit (1 point)' : 'lost by forfeit (0 points)'}</span>`;
  }
  const op = PID_MAP.get(pr.other);
  if (op == null) return '';
  const mine = pr.white ? pr.res : (pr.res == null ? null : 1 - pr.res);
  const word = mine == null ? '' : mine === 1 ? ' · won' : mine === 0 ? ' · lost' : ' · drew';
  return `<span>Round ${pr.r}: ${pr.white ? 'White' : 'Black'} vs <b>${esc(P[op].name)}</b>${word}</span>`;
}

// The published board of a player, for the player page.
function pairingFor(i) {
  if (!PID_MAP) return null;
  const pid = pidOf(i);
  for (let r = 1; r <= DATA.meta.rounds; r++) {
    for (const b of roundOf(r)) {
      if (b.w === pid) return { r, other: b.b, white: true, res: b.res, kind: b.kind };
      if (b.b === pid) return { r, other: b.w, white: false, res: b.res, kind: b.kind };
    }
  }
  return null;
}

init();
