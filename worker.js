// Worker for the live results: serves the static page and a small shared
// store of round results in D1, so every phone sees the same event.
const MAX_BODY = 400000;

const json = (obj, status = 200) => new Response(JSON.stringify(obj), {
  status,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
});

async function ensure(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS live (
    grade TEXT NOT NULL,
    round INTEGER NOT NULL,
    body TEXT NOT NULL,
    updated INTEGER NOT NULL,
    PRIMARY KEY (grade, round)
  )`).run();
}

const cleanBoard = (b) => {
  if (!b || typeof b !== 'object') return null;
  const w = String(b.w || '').slice(0, 40);
  if (!w) return null;
  const kind = b.kind === 'bye' || b.kind === 'out' || b.kind === 'forfeit' ? b.kind : 'game';
  const bb = kind === 'game' ? String(b.b || '').slice(0, 40) : (kind === 'forfeit' ? String(b.b || '').slice(0, 40) || null : null);
  if (kind === 'game' && !bb) return null;
  // a board that is published but not played yet has no result
  let res = b.res == null ? null : Number(b.res);
  if (res === null) {
    if (kind !== 'game') res = 0;
  } else if (!(res === 0 || res === 0.5 || res === 1)) {
    res = kind === 'out' ? 0 : 1;
  }
  return { w, b: bb, res, kind };
};

async function api(request, env, url) {
  const db = env.DB;
  if (!db) return json({ error: 'storage not attached' }, 503);
  await ensure(db);
  const grade = (url.searchParams.get('g') || '2nd').replace(/[^A-Za-z0-9-]/g, '').slice(0, 40) || '2nd';

  if (request.method === 'GET') {
    const { results } = await db.prepare('SELECT round, body, updated FROM live WHERE grade = ?').bind(grade).all();
    const rounds = {};
    let updated = 0;
    for (const row of results || []) {
      try { rounds[row.round] = { boards: JSON.parse(row.body), t: row.updated }; } catch (e) { /* skip a broken row */ }
      if (row.updated > updated) updated = row.updated;
    }
    return json({ grade, rounds, updated, now: Date.now() });
  }

  const origin = request.headers.get('origin');
  if (origin && origin !== url.origin) return json({ error: 'wrong origin' }, 403);

  // Writes are not open to everyone. Set LIVE_KEY on the Worker and open the
  // page once with ?edit=<key>; the browser keeps it. If the key is not set on
  // the Worker, the old open behavior stays.
  if (env.LIVE_KEY) {
    const key = request.headers.get('x-live-key') || url.searchParams.get('key');
    if (key !== env.LIVE_KEY) return json({ error: 'edit key needed' }, 403);
  }

  if (request.method === 'POST') {
    const text = await request.text();
    if (text.length > MAX_BODY) return json({ error: 'too large' }, 413);
    let body;
    try { body = JSON.parse(text); } catch (e) { return json({ error: 'bad json' }, 400); }
    const round = Number(body && body.round);
    if (!(round >= 1 && round <= 7)) return json({ error: 'bad round' }, 400);
    const list = Array.isArray(body.boards) ? body.boards.slice(0, 400) : [];
    const boards = [];
    for (const b of list) { const c = cleanBoard(b); if (c) boards.push(c); }
    await db.prepare(
      'INSERT INTO live (grade, round, body, updated) VALUES (?, ?, ?, ?) ON CONFLICT(grade, round) DO UPDATE SET body = excluded.body, updated = excluded.updated'
    ).bind(grade, round, JSON.stringify(boards), Date.now()).run();
    return json({ ok: true, grade, round, boards: boards.length });
  }

  if (request.method === 'DELETE') {
    const round = Number(url.searchParams.get('round'));
    if (round >= 1 && round <= 7) {
      await db.prepare('DELETE FROM live WHERE grade = ? AND round = ?').bind(grade, round).run();
    } else {
      await db.prepare('DELETE FROM live WHERE grade = ?').bind(grade).run();
    }
    return json({ ok: true });
  }

  return json({ error: 'bad method' }, 405);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === '/api/live') {
      try { return await api(request, env, url); } catch (e) { return json({ error: String(e) }, 500); }
    }
    return env.ASSETS.fetch(request);
  },
};
