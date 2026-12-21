/* 測試用假 Supabase：資料存在 localStorage，頻道用 BroadcastChannel（同一個瀏覽器的多個分頁共用） */
(function () {
  const K = 'fake-db';
  const uuid = () => crypto.randomUUID();
  const load = () => JSON.parse(localStorage.getItem(K) || 'null') || seed();
  const save = db => localStorage.setItem(K, JSON.stringify(db));
  function seed() {
    const t = Date.now();
    const db = { questions: [
      { id: uuid(), position: 1, question: '新郎新娘第一次約會的地點？', answers: ['淡水老街', '淡水'], show_answer: '淡水老街', created_at: t },
      { id: uuid(), position: 2, question: '新娘最喜歡吃的食物？', answers: ['小籠包'], show_answer: '小籠包', created_at: t + 1 },
    ], players: [], guesses: [], gid: 0,
    state: { id: 1, question_id: null, status: 'idle', round_id: uuid(), seconds: 90, ends_at: null, time_up: false, winner_guess_id: null, board: false, final: false, strokes: [] } };
    save(db); return db;
  }
  const norm = s => (s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const correct = (g, a) => a.some(x => { const n = norm(x); return n && (norm(g) === n || (n.length >= 2 && norm(g).includes(n))); });
  const sorted = db => db.questions.slice().sort((a, b) => a.position - b.position || a.created_at - b.created_at);
  const curQ = db => db.questions.find(q => q.id === db.state.question_id) || sorted(db)[0];
  const iso = ms => ms ? new Date(ms).toISOString() : null;

  const RPC = {
    game_public_state(db, a) {
      const s = db.state, q = curQ(db); let st = s.status, tu = s.time_up;
      if (st === 'open' && s.ends_at && Date.now() >= s.ends_at) { st = 'revealed'; tu = true; }
      const w = db.guesses.find(g => g.id === s.winner_guess_id);
      let hint = null;
      if (st === 'open' && q && (s.hint_shown || (s.ends_at && s.seconds > 0 && s.ends_at - Date.now() <= Math.min(30, s.seconds / 2) * 1000))) {
        const ans = q.answers[0] || q.show_answer || ''; hint = q.hint || ('□'.repeat(ans.length) + '（' + ans.length + ' 個字）');
      }
      const me = a && a.p_player ? db.players.find(p => p.id === a.p_player) : null;
      return { status: st, round: s.round_id, index: q ? sorted(db).indexOf(q) + 1 : 0, total: db.questions.length, question: q ? q.question : '',
        ends_at: iso(s.ends_at), now: iso(Date.now()), seconds: s.seconds, time_up: tu, winner: w ? w.name : null,
        answer: (st === 'won' || st === 'revealed') && q ? (q.show_answer || q.answers[0]) : null, board: s.board, final: s.final,
        leaders: s.board ? db.players.filter(p => p.score > 0).sort((x, y) => y.score - x.score).slice(0, 8).map(p => ({ name: p.name, score: p.score })) : null,
        hint, hint_shown: !!s.hint_shown, auto_start_at: st === 'idle' ? iso(s.auto_start_at) : null, my_score: me ? me.score : null, player_ok: !(a && a.p_player) || !!me };
    },
    game_join(db, a) { const n = (a.p_name || '').trim(); if (!n || n.length > 12) return { ok: false, reason: 'bad_name' };
      const ex = db.players.find(p => p.name.toLowerCase() === n.toLowerCase()); if (ex) return { ok: true, id: ex.id, secret: ex.secret, name: ex.name, rejoined: true }; const p = { id: uuid(), secret: uuid(), name: n, score: 0, last: 0 }; db.players.push(p); return { ok: true, id: p.id, secret: p.secret, name: n }; },
    game_rename(db, a) { const p = db.players.find(p => p.id === a.p_id && p.secret === a.p_secret); if (!p) return { ok: false, reason: 'no_player' }; p.name = a.p_name.trim(); return { ok: true, name: p.name }; },
    game_submit(db, a) {
      const p = db.players.find(p => p.id === a.p_id && p.secret === a.p_secret); if (!p) return { ok: false, reason: 'no_player' };
      if (Date.now() - p.last < 1200) return { ok: false, reason: 'too_fast' };
      const s = db.state; if (s.status !== 'open') return { ok: false, reason: 'closed' };
      if (s.ends_at && Date.now() >= s.ends_at) { s.status = 'revealed'; s.time_up = true; return { ok: false, reason: 'closed' }; }
      const ok = correct(a.p_text, curQ(db).answers); p.last = Date.now();
      const g = { id: ++db.gid, round_id: s.round_id, player_id: p.id, name: p.name, body: a.p_text.trim(), is_correct: ok, manual: false };
      db.guesses.push(g); let first = false;
      if (ok && !s.winner_guess_id) { first = true; s.status = 'won'; s.winner_guess_id = g.id; p.score++; }
      return { ok: true, correct: ok, first };
    },
    game_admin_start(db) { const s = db.state; if (s.status !== 'idle') return; const q = curQ(db); if (!q) throw { message: '還沒有題目' };
      Object.assign(s, { question_id: q.id, status: 'open', round_id: uuid(), ends_at: s.seconds ? Date.now() + s.seconds * 1000 : null, time_up: false, winner_guess_id: null, board: false, final: false, hint_shown: false, auto_start_at: null }); },
    game_admin_reveal(db, a) { if (db.state.status === 'open') Object.assign(db.state, { status: 'revealed', time_up: !!a.p_time_up }); },
    game_admin_next(db) { const l = sorted(db), i = l.indexOf(curQ(db)); if (i >= l.length - 1) Object.assign(db.state, { board: true, final: true });
      else Object.assign(db.state, { auto_start_at: Date.now() + 10000, question_id: l[i + 1].id, status: 'idle', ends_at: null, time_up: false, winner_guess_id: null, board: false, final: false, hint_shown: false, strokes: [], round_id: uuid() }); },
    game_admin_mark(db, a) { const s = db.state; if (s.winner_guess_id || !['open', 'revealed'].includes(s.status)) return; const g = db.guesses.find(g => g.id === a.p_guess && g.round_id === s.round_id); if (!g) return;
      g.is_correct = g.manual = true; s.status = 'won'; s.winner_guess_id = g.id; db.players.find(p => p.id === g.player_id).score++; },
    game_admin_cancel_auto(db) { db.state.auto_start_at = null; },
    game_admin_hint(db) { if (db.state.status === 'open') db.state.hint_shown = true; },
    game_admin_board(db, a) { db.state.board = !!a.p_on; if (!a.p_on) db.state.final = false; },
    game_admin_save_strokes(db, a) { db.state.strokes = a.p_strokes; },
    game_admin_set_seconds(db, a) { db.state.seconds = a.p_seconds; },
    game_admin_goto(db, a) { Object.assign(db.state, { question_id: a.p_question, status: 'idle', ends_at: null, winner_guess_id: null, board: false, final: false, hint_shown: false, strokes: [], round_id: uuid() }); },
    game_admin_reset(db) { Object.assign(db.state, { question_id: null, status: 'idle', ends_at: null, winner_guess_id: null, board: false, final: false, strokes: [], round_id: uuid() }); db.players = []; db.guesses = []; },
  };
  const TABLE = { game_questions: 'questions', game_guesses: 'guesses', game_players: 'players' };

  function query(table) {
    let filters = [], ord = [], lim = null, single = false, op = 'select', payload = null;
    const q = {
      select() { return q; }, eq(c, v) { filters.push([c, v]); return q; },
      order(c, o) { ord.push([c, o && o.ascending === false]); return q; }, limit(n) { lim = n; return q; },
      single() { single = true; return q; }, maybeSingle() { single = true; return q; },
      update(p) { op = 'update'; payload = p; return q; }, insert(p) { op = 'insert'; payload = p; return q; }, delete() { op = 'delete'; return q; },
      then(res, rej) { return Promise.resolve(run()).then(res, rej); },
    };
    function run() {
      const db = load();
      if (table === 'game_state') { const r = db.state; return { data: single ? { ...r, ends_at: iso(r.ends_at) } : [r], error: null }; }
      const key = TABLE[table];
      if (op === 'insert') { db[key].push({ id: uuid(), created_at: Date.now(), ...payload }); save(db); return { data: null, error: null }; }
      let rows = db[key].filter(r => filters.every(([c, v]) => r[c] === v));
      if (op === 'update') { rows.forEach(r => Object.assign(r, payload)); save(db); return { data: null, error: null }; }
      if (op === 'delete') { db[key] = db[key].filter(r => !rows.includes(r)); save(db); return { data: null, error: null }; }
      rows = rows.slice(); ord.slice().reverse().forEach(([c, desc]) => rows.sort((a, b) => (a[c] > b[c] ? 1 : a[c] < b[c] ? -1 : 0) * (desc ? -1 : 1)));
      if (lim) rows = rows.slice(0, lim);
      return { data: single ? rows[0] || null : rows, error: null };
    }
    return q;
  }

  window.supabase = { createClient() {
    return {
      rpc(fn, args) { return new Promise(r => setTimeout(() => { const db = load(); try { const data = RPC[fn](db, args || {}); save(db); r({ data: data === undefined ? null : data, error: null }); } catch (e) { r({ data: null, error: e }); } }, 20)); },
      from: query,
      auth: {
        getSession: async () => ({ data: { session: localStorage.getItem('fake-session') ? { access_token: 't' } : null } }),
        signInWithPassword: async ({ password }) => { if (password !== 'pw') return { error: { message: 'Invalid login credentials' } }; localStorage.setItem('fake-session', '1'); return { data: { session: { access_token: 't' } } }; },
        signOut: async () => localStorage.removeItem('fake-session'),
        onAuthStateChange() {},
      },
      realtime: { setAuth() {} },
      channel(name) {
        const bc = new BroadcastChannel(name); const handlers = [];
        bc.onmessage = e => handlers.forEach(h => h({ payload: e.data }));
        return { on(t, f, h) { handlers.push(h); return this; }, subscribe(cb) { setTimeout(() => cb && cb('SUBSCRIBED'), 30); return this; }, send(m) { bc.postMessage(m.payload); return Promise.resolve('ok'); } };
      },
    };
  } };
})();
