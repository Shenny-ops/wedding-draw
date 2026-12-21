/* 新人平板 */
{
  const { sb, $, rpc, err, net, fit, drawSeg, redraw, syncClock, secondsLeft } = G;
  const COLORS = ['#2B2721', '#A4523E', '#D08A2E', '#5C6838', '#3F6C8C', '#8B5A8C'];
  const board = { canvas: $('tCanvas'), strokes: [] };
  let pen = { color: COLORS[0], size: 9, erase: false };
  let pub = null, row = null, questions = [], guesses = [], channel = null, sid = 0, revealSent = null;
  let penOnly = false; try { penOnly = localStorage.getItem('wdg-penonly') === '1'; } catch (e) {}
  $('penOnly').checked = penOnly;

  const showErr = t => { $('tErr').textContent = t || ''; };
  const act = async (fn, args) => { showErr(''); try { await rpc(fn, args); await refresh(); } catch (e) { showErr(err(e)); } };

  G.requireAdmin('新人平板', start);
  $('logout').onclick = G.logout;

  async function start() {
    channel = sb.channel(G.DRAW_TOPIC, { config: { private: true, broadcast: { self: false } } });
    channel.subscribe(status => { if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') net('畫筆同步中斷，正在重新連線…'); else if (status === 'SUBSCRIBED') net(''); });
    await refresh(true);
    loop();
    new ResizeObserver(() => fit(board)).observe($('tCanvas').parentElement);
  }

  /* 讀資料 */
  async function refresh(first) {
    const [p, r, q, g] = await Promise.all([
      rpc('game_public_state'),
      sb.from('game_state').select('question_id, round_id, status, strokes, seconds').eq('id', 1).single(),
      sb.from('game_questions').select('id, position, question, answers, show_answer, hint, created_at').order('position').order('created_at').order('id'),
    ]);
    if (r.error) throw r.error; if (q.error) throw q.error;
    syncClock(p.now);
    const prev = row;
    pub = p; row = r.data; questions = q.data;
    if (first) { board.strokes = Array.isArray(row.strokes) ? row.strokes : []; sid = board.strokes.reduce((m, s) => Math.max(m, s.id || 0), 0); fit(board); }
    else if (prev && row.status === 'idle' && prev.round_id !== row.round_id) {   // 換題或重設時清空畫布
      board.strokes = []; redraw(board); send({ t: 'clear' });
    }
    const gr = await sb.from('game_guesses').select('id, name, body, is_correct, manual').eq('round_id', row.round_id).order('id', { ascending: false }).limit(60);
    if (gr.error) throw gr.error;
    guesses = gr.data;
    render();
  }
  async function loop() {
    try { await refresh(); net(''); } catch (e) { net(err(e)); }
    setTimeout(loop, 1000);
  }

  /* 畫面 */
  function currentQ() {
    const id = row && row.question_id;
    return questions.find(x => x.id === id) || questions[pub ? pub.index - 1 : 0] || null;
  }
  function render() {
    const q = currentQ(), st = pub.status, last = pub.index >= pub.total;
    $('tNo').textContent = pub.index || '-'; $('tTotal').textContent = pub.total;
    $('tQ').textContent = q ? q.question : '還沒有題目，請先到題目設定新增';
    $('tAns').textContent = q && q.answers.length ? `${q.show_answer || q.answers[0]}（也接受：${q.answers.join('、')}）` : '還沒設定答案';
    $('btnStart').disabled = st !== 'idle' || !pub.total;
    $('btnStart').textContent = st === 'open' ? '搶答中…' : '開始搶答';
    $('btnReveal').disabled = st !== 'open';
    $('btnNext').textContent = last ? '公布總排名' : '下一題 →';
    $('btnNext').classList.toggle('gold', last && (st === 'won' || st === 'revealed'));
    $('btnNext').disabled = st === 'open' || !pub.total;
    $('btnBoard').textContent = pub.board ? '關閉排行榜' : '顯示排行榜';
    $('tHintTxt').textContent = q ? '提示：' + (q.hint || '（沒填，會自動顯示答案字數）') : '';
    $('tHint').hidden = !pub.hint; $('tHint').textContent = pub.hint ? '投影幕顯示中：' + pub.hint : '';
    $('btnHint').disabled = st !== 'open' || !!pub.hint;
    $('btnHint').textContent = pub.hint ? '提示已顯示' : '顯示提示';
    const tg = $('tGuesses'); tg.innerHTML = '';
    if (!guesses.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = st === 'idle' ? '按「開始搶答」後，答案會出現在這裡' : '還沒有人作答'; tg.appendChild(li); }
    const canMark = !pub.winner && (st === 'open' || st === 'revealed');
    guesses.forEach(g => {
      const li = document.createElement('li'); if (g.is_correct) li.className = 'hit';
      const a = document.createElement('span'); a.className = 'who'; a.textContent = g.name;
      const b = document.createElement('span'); b.className = 'what'; b.textContent = g.body;
      li.append(a, b);
      if (g.is_correct) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = g.manual ? '人工判定' : '答對'; li.append(t); }
      else if (canMark) { const ok = document.createElement('button'); ok.className = 'ok'; ok.textContent = '算對'; ok.onclick = () => act('game_admin_mark', { p_guess: g.id }); li.append(ok); }
      tg.appendChild(li);
    });
    tick();
  }
  let autoSent = null;
  function tick() {
    if (!pub) return;
    const st = pub.status, ts = $('tStatus');
    // 按「下一題」後 10 秒自動開始搶答
    const autoSec = st === 'idle' && pub.auto_start_at ? secondsLeft(pub.auto_start_at) : null;
    $('tAuto').hidden = autoSec === null;
    if (autoSec !== null) {
      $('tAutoTxt').textContent = `${autoSec} 秒後自動開始搶答`;
      $('btnStart').textContent = `馬上開始（${autoSec}）`;
      if (autoSec === 0 && autoSent !== pub.round) { autoSent = pub.round; act('game_admin_start'); }
    } else if (st === 'idle') $('btnStart').textContent = '開始搶答';
    const sec = st === 'open' && pub.ends_at ? secondsLeft(pub.ends_at) : null;
    ts.textContent = st === 'open' ? (sec !== null ? `搶答中・剩 ${sec} 秒` : '搶答中') : st === 'won' ? `${pub.winner} 答對了` : st === 'revealed' ? (pub.time_up ? '時間到' : '已公布答案') : autoSec !== null ? `準備中・${autoSec} 秒後開始` : '等待開始';
    ts.className = 'pill ' + (st === 'open' ? (sec !== null && sec <= 10 ? 'urgent' : 'open') : st === 'idle' ? '' : 'won');
    if (sec === 0 && revealSent !== pub.round) { revealSent = pub.round; rpc('game_admin_reveal', { p_time_up: true }).then(refresh).catch(() => {}); }
  }
  setInterval(tick, 250);

  /* 按鈕 */
  $('btnStart').onclick = () => act('game_admin_start');
  $('btnCancelAuto').onclick = () => act('game_admin_cancel_auto');
  $('btnReveal').onclick = () => act('game_admin_reveal', { p_time_up: false });
  $('btnNext').onclick = async () => {
    const last = pub.index >= pub.total;
    await act('game_admin_next');
    if (!last) { board.strokes = []; redraw(board); send({ t: 'clear' }); }
  };
  $('btnBoard').onclick = () => act('game_admin_board', { p_on: !pub.board });
  $('btnHint').onclick = () => act('game_admin_hint');

  /* 畫畫 */
  let outbox = [], pending = [], cur = null, saveT = 0;
  function send(m) { outbox.push(m); }
  setInterval(() => {
    if (pending.length && cur) { outbox.push({ t: 'pts', id: cur.id, pts: pending }); pending = []; }
    else if (pending.length && sid) { outbox.push({ t: 'pts', id: sid, pts: pending }); pending = []; }
    if (!outbox.length || !channel) return;
    const batch = outbox; outbox = [];
    channel.send({ type: 'broadcast', event: 'draw', payload: { ops: batch } }).catch(() => {});
  }, 100);
  function saveSoon() {
    clearTimeout(saveT);
    saveT = setTimeout(() => rpc('game_admin_save_strokes', { p_strokes: board.strokes }).catch(e => showErr(err(e))), 1200);
  }

  const c = $('tCanvas');
  const pos = e => { const r = c.getBoundingClientRect(); return [+((e.clientX - r.left) / r.width).toFixed(4), +((e.clientY - r.top) / r.height).toFixed(4)]; };
  // 擋掉 iPad 長按選取／放大鏡
  c.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
  document.addEventListener('selectstart', e => { if (!(e.target instanceof HTMLInputElement)) e.preventDefault(); });
  document.addEventListener('contextmenu', e => { if (e.target === c) e.preventDefault(); });
  c.addEventListener('pointerdown', e => {
    if (penOnly && e.pointerType === 'touch') return;
    e.preventDefault(); c.setPointerCapture(e.pointerId);
    cur = { id: ++sid, color: pen.color, size: pen.size, erase: pen.erase, pts: [pos(e)] };
    board.strokes.push(cur); drawSeg(board, cur, 0);
    send({ t: 'start', id: cur.id, color: cur.color, size: cur.size, erase: cur.erase });
    pending = [cur.pts[0]];
  });
  c.addEventListener('pointermove', e => {
    if (!cur) return;
    const list = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ev of list) {
      const p = pos(ev), l = cur.pts[cur.pts.length - 1];
      if (Math.hypot(p[0] - l[0], p[1] - l[1]) < .003) continue;
      const f = cur.pts.length; cur.pts.push(p); drawSeg(board, cur, f); pending.push(p);
    }
  });
  const end = () => { if (cur) { if (pending.length) { outbox.push({ t: 'pts', id: cur.id, pts: pending }); pending = []; } cur = null; saveSoon(); } };
  c.addEventListener('pointerup', end); c.addEventListener('pointercancel', end);

  COLORS.forEach((col, i) => {
    const b = document.createElement('button');
    b.className = 'swatch' + (i ? '' : ' on'); b.style.background = col; b.dataset.c = col; b.setAttribute('aria-label', '顏色');
    b.onclick = () => { pen.color = col; pen.erase = false; $('eraser').classList.remove('on'); mark(); };
    $('swatches').appendChild(b);
  });
  const mark = () => document.querySelectorAll('.swatch').forEach(x => x.classList.toggle('on', !pen.erase && x.dataset.c === pen.color));
  document.querySelectorAll('[data-size]').forEach(b => b.onclick = () => { pen.size = +b.dataset.size; document.querySelectorAll('[data-size]').forEach(x => x.classList.toggle('on', x === b)); });
  $('eraser').onclick = () => { pen.erase = !pen.erase; $('eraser').classList.toggle('on', pen.erase); mark(); };
  $('undo').onclick = () => { const s = board.strokes.pop(); if (!s) return; redraw(board); send({ t: 'undo', id: s.id }); saveSoon(); };
  $('clear').onclick = () => { board.strokes = []; redraw(board); send({ t: 'clear' }); saveSoon(); };
  $('penOnly').onchange = e => { penOnly = e.target.checked; try { localStorage.setItem('wdg-penonly', penOnly ? '1' : '0'); } catch (x) {} };

  // 平板螢幕保持亮著（支援的瀏覽器才有）
  async function wake() { try { if ('wakeLock' in navigator && !document.hidden) await navigator.wakeLock.request('screen'); } catch (e) {} }
  document.addEventListener('visibilitychange', wake); wake();
}
