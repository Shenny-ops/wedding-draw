/* 投影幕 */
{
  const { sb, $, rpc, err, net, fit, drawSeg, redraw, syncClock, secondsLeft, fmt } = G;
  const board = { canvas: $('sCanvas'), strokes: [] };
  let pub = null, guesses = [], lastKey = null, lastStatus = null;
  const seen = new Set();

  const JOIN_URL = new URL('./', location.href).href;
  try { new QRCode($('sQR'), { text: JOIN_URL, width: 320, height: 320, colorDark: '#2B2721', colorLight: '#ffffff', correctLevel: QRCode.CorrectLevel.M }); }
  catch (e) { $('sQR').textContent = JOIN_URL; $('sQR').style.fontSize = '1cqw'; }

  G.requireAdmin('投影幕', start);
  $('logout').onclick = G.logout;

  async function start() {
    await loadStrokes();
    const ch = sb.channel(G.DRAW_TOPIC, { config: { private: true, broadcast: { self: false } } });
    ch.on('broadcast', { event: 'draw' }, ({ payload }) => (payload.ops || []).forEach(apply));
    ch.subscribe(status => {
      if (status === 'SUBSCRIBED') { net(''); loadStrokes(); }   // 重新連上時補回畫面
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') net('畫面同步中斷，正在重新連線…');
    });
    new ResizeObserver(() => fit(board)).observe($('sCanvas').parentElement);
    loop();
  }

  async function loadStrokes() {
    const { data, error } = await sb.from('game_state').select('strokes').eq('id', 1).single();
    if (error) return;
    board.strokes = Array.isArray(data.strokes) ? data.strokes : [];
    fit(board);
  }
  function apply(m) {
    if (m.t === 'start') board.strokes.push({ id: m.id, color: m.color, size: m.size, erase: m.erase, pts: [] });
    else if (m.t === 'pts') { const s = board.strokes.find(s => s.id === m.id); if (!s) return; const f = s.pts.length; s.pts.push(...m.pts); drawSeg(board, s, f); }
    else if (m.t === 'undo') { board.strokes = board.strokes.filter(s => s.id !== m.id); redraw(board); }
    else if (m.t === 'clear') { board.strokes = []; redraw(board); }
  }

  async function refresh() {
    const p = await rpc('game_public_state');
    syncClock(p.now);
    const { data, error } = await sb.from('game_guesses').select('id, name, body, is_correct, manual').eq('round_id', p.round).order('id', { ascending: false }).limit(14);
    if (error) throw error;
    const key = p.index + ':' + p.round;
    if (lastKey && lastKey !== key && p.status === 'idle') loadStrokes();      // 換題時清掉畫面
    if (lastStatus && lastStatus !== 'won' && p.status === 'won' && lastKey === key) celebrate();
    lastKey = key; lastStatus = p.status;
    pub = p; guesses = data.reverse();
    render();
  }
  async function loop() {
    try { await refresh(); net(''); } catch (e) { net(err(e)); }
    setTimeout(loop, 1000);
  }

  const STATUS = { idle: '等待開始', open: '搶答中', won: '有人答對了', revealed: '已公布答案' };
  function render() {
    const p = pub, st = p.status;
    $('sNo').textContent = 'Q' + (p.index || '-');
    $('sQ').textContent = p.question || '題目準備中';
    $('sCount').textContent = guesses.length >= 14 ? '14+' : guesses.length;
    const feed = $('sFeed'); feed.innerHTML = '';
    if (!guesses.length) { const li = document.createElement('li'); li.className = 'empty'; li.textContent = st === 'idle' ? '新人開始畫之後，大家就可以搶答' : '快來搶答！'; feed.appendChild(li); }
    guesses.forEach(g => {
      const li = document.createElement('li');
      li.className = (g.is_correct ? 'hit' : '') + (seen.has(g.id) ? '' : ' new'); seen.add(g.id);
      const b = document.createElement('b'); b.textContent = g.name;
      li.append(b, document.createTextNode(g.is_correct ? (p.winner === g.name && st === 'won' ? '答對了！' : '答對') : g.body));
      feed.appendChild(li);
    });
    const w = $('sWinner');
    if ((st === 'won' || st === 'revealed') && !p.board) {
      w.hidden = false;
      const manual = guesses.some(g => g.manual);
      $('oKicker').textContent = st === 'won' ? (manual ? '新人判定答對' : '搶答成功') : (p.time_up ? '時間到' : '公布答案');
      $('oName').textContent = st === 'won' ? `${p.winner} 答對了！` : '沒有人猜到！';
      $('oAns').textContent = p.answer || '';
    } else w.hidden = true;
    const bd = $('sBoard'); bd.hidden = !p.board;
    if (p.board) {
      $('bTitle').textContent = p.final ? '總排名' : '目前排行榜';
      const list = $('bList'); list.innerHTML = '';
      const rows = p.leaders || [];
      if (!rows.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = '還沒有人得分'; list.appendChild(li); }
      let rank = 0, prev = null;
      rows.forEach((r, i) => {
        if (r.score !== prev) { rank = i + 1; prev = r.score; }
        const li = document.createElement('li'); if (rank <= 3) li.className = 'r' + rank;
        const a = document.createElement('span'); a.className = 'rk'; a.textContent = rank;
        const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = r.name;
        const pt = document.createElement('span'); pt.className = 'pt'; pt.textContent = r.score + ' 分';
        li.append(a, nm, pt); list.appendChild(li);
      });
    }
    tick();
  }
  let lastTick = -1;
  function tick() {
    if (!pub) return;
    const st = pub.status, timed = st === 'open' && pub.ends_at, sec = timed ? secondsLeft(pub.ends_at) : 0, urgent = timed && sec <= 10;
    const tm = $('sTimer');
    tm.className = 's-timer' + (timed ? (urgent ? ' urgent' : '') : ' off');
    tm.textContent = timed ? fmt(sec) : st === 'open' ? '不限時' : STATUS[st];
    $('sBar').classList.toggle('urgent', !!urgent);
    $('sBar').firstElementChild.style.width = timed ? Math.min(100, sec / pub.seconds * 100) + '%' : (st === 'open' ? '100%' : '0');
    if (timed && sec <= 5 && sec > 0 && sec !== lastTick) { lastTick = sec; tone([880], 0); }
  }
  setInterval(tick, 250);

  /* 音效 */
  let actx = null;
  $('btnSound').onclick = () => {
    try { if (actx) { actx.close(); actx = null; } else { actx = new (window.AudioContext || window.webkitAudioContext)(); tone([523, 659, 784], .09); } }
    catch (e) { actx = null; }
    $('btnSound').textContent = actx ? '音效：開' : '開啟音效';
    $('btnSound').classList.toggle('on', !!actx);
  };
  function tone(freqs, gap) {
    if (!actx) return;
    freqs.forEach((f, i) => {
      const o = actx.createOscillator(), g = actx.createGain(), t = actx.currentTime + i * gap;
      o.type = 'triangle'; o.frequency.value = f;
      g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(.25, t + .02); g.gain.exponentialRampToValueAtTime(.001, t + .5);
      o.connect(g).connect(actx.destination); o.start(t); o.stop(t + .55);
    });
  }
  /* 彩帶 */
  const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function celebrate() {
    tone([523, 659, 784, 1047], .11);
    if (reduce) return;
    const c = $('confetti'), r = c.getBoundingClientRect(); if (!r.width) return;
    c.width = r.width; c.height = r.height;
    const x = c.getContext('2d'), cols = ['#A98236', '#5C6838', '#A4523E', '#D9C08A', '#869061', '#fff'];
    const ps = Array.from({ length: 160 }, () => ({ x: Math.random() * c.width, y: -20 - Math.random() * c.height * .5, vx: (Math.random() - .5) * 2, vy: 2 + Math.random() * 3, w: 5 + Math.random() * 7, h: 7 + Math.random() * 9, a: Math.random() * 6, va: (Math.random() - .5) * .3, c: cols[Math.floor(Math.random() * cols.length)] }));
    const t0 = performance.now();
    (function frame(t) {
      x.clearRect(0, 0, c.width, c.height);
      ps.forEach(p => { p.x += p.vx; p.y += p.vy; p.a += p.va; x.save(); x.translate(p.x, p.y); x.rotate(p.a); x.fillStyle = p.c; x.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); x.restore(); });
      if (t - t0 < 3500) requestAnimationFrame(frame); else x.clearRect(0, 0, c.width, c.height);
    })(t0);
  }

  /* 全螢幕 */
  $('btnFull').onclick = async () => {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); } catch (e) {}
  };
  document.addEventListener('fullscreenchange', () => {
    document.body.classList.toggle('full', !!document.fullscreenElement);
    $('btnFull').textContent = document.fullscreenElement ? '離開全螢幕' : '全螢幕';
    requestAnimationFrame(() => fit(board));
  });
  async function wake() { try { if ('wakeLock' in navigator && !document.hidden) await navigator.wakeLock.request('screen'); } catch (e) {} }
  document.addEventListener('visibilitychange', wake); wake();
}
