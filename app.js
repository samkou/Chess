// App logic: player views, compare tool, watchlist and team analysis. Reads data.json.

const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const norm = (s) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/[^a-z0-9]/g, '');

let DATA, P, N, SIMS, DSIMS, R2, SC, LIVE16, byIndex, idIndex, pairMap, teamPrizeByName;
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
  R2 = DATA.meta.scoreBuckets;
  teamPrizeByName = new Map((DATA.teamPrizes || []).map((t) => [t.name, t]));

  byIndex = new Map(P.map((p) => [p.i, p]));
  idIndex = new Map(P.filter((p) => p.uscf && p.uscf !== '0').map((p) => [p.uscf, p.i]));

  const bin = atob(DATA.scoresB64);
  SC = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) SC[i] = bin.charCodeAt(i);
  LIVE16 = null;
  if (DATA.roundsB64) {
    const raw = atob(DATA.roundsB64);
    const buf = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) buf[i] = raw.charCodeAt(i);
    LIVE16 = new Uint16Array(buf.buffer);
  }

  // every opponent pair with a chance of 0.2% or more, for the compare tool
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
    for (const v of ['players', 'teams', 'prizes', 'live', 'method']) {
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
    if (p.halfByes > 0 && r > DATA.meta.rounds - p.halfByes) byeRounds.push(`R${r} half`);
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
      <p class="hint" style="margin-top:-4px">Chance to meet in at least one round, the most likely round, and the average points for ${esc(p.name.split(' ')[0])} in that game over ${SIMS.toLocaleString()} runs.</p>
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
      : 'These two meet in less than 0.2% of the runs.'}</p>`;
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

  for (let s = 0; s < SIMS; s++) {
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
// Enter the results that are already known. The app keeps only the simulated
// tournaments that agree with them, so every number becomes a live forecast.
const LIVE_CODE = { 0: '·', 1: 'L', 2: 'D', 3: 'W' };

function initLive() {
  const sel = $('#live-round');
  if (!LIVE16) {
    $('#live-entry').innerHTML = `<h2>Live results</h2>
      <p class="hint" style="margin-top:-6px">Live mode uses the round-by-round results of every run, and only the
      2nd grade page stores them. Open the 2nd grade page to use it.</p>`;
    $('#live-out').classList.add('hidden');
    return;
  }
  sel.innerHTML = Array.from({ length: DATA.meta.rounds }, (_, r) => `<option value="${r + 1}">Round ${r + 1}</option>`).join('');
  sel.addEventListener('change', () => { state.liveRound = Number(sel.value); renderLiveList(); });
  $('#live-search').addEventListener('input', renderLiveList);
  $('#live-clear').addEventListener('click', () => {
    state.live.clear(); renderLiveList(); renderLiveOut();
  });
  $('#live-players').addEventListener('click', (e) => {
    const b = e.target.closest('[data-live]');
    if (!b) return;
    const key = b.dataset.live;
    const v = (state.live.get(key) || 0) + 1;
    if (v > 3) state.live.delete(key); else state.live.set(key, v);
    renderLiveList(); renderLiveOut();
  });
  renderLiveList();
  renderLiveOut();
}

function renderLiveList() {
  const q = norm($('#live-search').value);
  const has = (p) => [...state.live.keys()].some((k) => k.startsWith(p.i + ':'));
  let rows = P.filter((p) => !q || norm(p.name).includes(q));
  rows.sort((a, b) => (has(b) ? 1 : 0) - (has(a) ? 1 : 0) || b.rating - a.rating);
  rows = rows.slice(0, 40);
  if (!rows.length) { $('#live-players').innerHTML = `<p class="empty">No player found.</p>`; return; }
  $('#live-players').innerHTML = rows.map((p) => {
    const chips = Array.from({ length: DATA.meta.rounds }, (_, r) => {
      const k = `${p.i}:${r + 1}`;
      const v = state.live.get(k) || 0;
      return `<button class="chip-res c${v}" data-live="${k}" title="Round ${r + 1}: click to change the result">${LIVE_CODE[v]}</button>`;
    }).join('');
    return `<div class="live-row">
      <span class="nm">${esc(p.name)}</span>
      <span class="rt">${p.estimated ? '≈' : ''}${p.rating}</span>
      <span class="chips-res">${chips}</span>
    </div>`;
  }).join('');
}

function matchingSims() {
  const need = [...state.live.entries()].map(([k, v]) => {
    const [i, r] = k.split(':').map(Number);
    return { i, r, v };
  });
  const out = [];
  for (let s = 0; s < DSIMS; s++) {
    let ok = true;
    for (const q of need) {
      if (((LIVE16[s * N + q.i] >> (2 * (q.r - 1))) & 3) !== q.v) { ok = false; break; }
    }
    if (ok) out.push(s);
  }
  return out;
}

function renderLiveOut() {
  const el = $('#live-out');
  el.classList.remove('hidden');
  const entered = state.live.size;
  if (!entered) {
    el.innerHTML = `<h3>No results entered</h3>
      <p class="hint" style="margin-top:-4px">Click a round box in the list and choose W (win), D (draw) or L (loss).
        The forecast then uses only the runs that agree with these results.</p>`;
    return;
  }
  const idx = matchingSims();
  const n = idx.length;
  if (!n) {
    el.innerHTML = `<h3>No run matches these results</h3>
      <p class="hint" style="margin-top:-4px">These results never happen together in the model.
        Check the results, or clear one of them.</p>`;
    return;
  }
  const sum = new Float64Array(N), medal = new Float64Array(N), first = new Float64Array(N), place = new Float64Array(N);
  const cut = Math.min(DATA.prizes.medalPlaces, N);
  for (const s of idx) {
    const row = Array.from({ length: N }, (_, i) => i);
    row.sort((a, b) => SC[s * N + b] - SC[s * N + a]);
    const cutScore = SC[s * N + row[cut - 1]];
    for (let k = 0; k < N;) {
      let e = k;
      const sc = SC[s * N + row[k]];
      while (e + 1 < N && SC[s * N + row[e + 1]] === sc) e++;
      for (let j = k; j <= e; j++) {
        const i = row[j];
        place[i] += k + 1 + (e - k) / 2;
        if (k === 0) first[i] += 1 / (e - k + 1);
        if (sc >= cutScore) medal[i]++;
      }
      k = e + 1;
    }
    for (let i = 0; i < N; i++) sum[i] += SC[s * N + i] / 2;
  }
  const rows = Array.from({ length: N }, (_, i) => i)
    .sort((a, b) => sum[b] - sum[a] || a - b).slice(0, 15);
  const record = (i) => Array.from({ length: DATA.meta.rounds }, (_, r) => LIVE_CODE[state.live.get(`${i}:${r + 1}`) || 0]).join('');
  const pctN = (x) => (x > 0 && x < 1
    ? `${pct(x)} <span class="pm" title="95% sampling error on ${n.toLocaleString()} runs">±${(1.96 * Math.sqrt(x * (1 - x) / n) * 100).toFixed(1)}</span>`
    : pct(x));

  el.innerHTML = `<h3>Live forecast · ${n.toLocaleString()} of ${DSIMS.toLocaleString()} stored runs still possible</h3>
    <p class="hint" style="margin-top:-4px">Scores on the left are the results you entered. A blank round is still open.
      The change is against the forecast before any result.</p>
    <table>
      <thead><tr><th>Player</th><th>Results</th><th class="num">Exp. final points</th><th class="num">Change</th>
        <th class="num">Medal</th><th class="num">Chance of 1st</th><th class="num">Average place</th></tr></thead>
      <tbody>${rows.map((i) => {
        const p = byIndex.get(i);
        const avg = sum[i] / n;
        const diff = avg - p.avg;
        return `<tr class="clickable" data-player="${i}">
          <td><div class="who"><span>${esc(p.name)}</span><span class="s">${esc(p.team || 'no team')}</span></div></td>
          <td class="mono">${record(i)}</td>
          <td class="num mono"><b>${avg.toFixed(2)}</b></td>
          <td class="num mono ${diff > 0.02 ? 'good' : diff < -0.02 ? 'bad' : 'muted'}">${diff > 0 ? '+' : ''}${diff.toFixed(2)}</td>
          <td class="num mono">${pctN(medal[i] / n)}</td>
          <td class="num mono">${pctN(first[i] / n)}</td>
          <td class="num mono muted">${(place[i] / n).toFixed(1)}</td>
        </tr>`
      }).join('')}</tbody>
    </table>
    <p class="hint">A blank box is a round with no result yet. A requested bye shows as no game.</p>`;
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
    const share = pm ? pm.inTop3 : t.inTop3.get(i) / SIMS;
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
    return `<div class="bar" title="${k / 2} pts: ${pct(c / SIMS)}"><div class="fill" style="height:${h}%"></div></div>`;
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

init();
