/* 投影幕 */
{
  const { sb, $, rpc, err, net, fit, drawSeg, redraw, syncClock, secondsLeft, fmt } = G;
  const board = { canvas: $('sCanvas'), strokes: [] };
  let pub = null, guesses = [], lastKey = null, lastStatus = null;
  const seen = new Set();
  let hintPlayed = false;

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
    G.setBi($('sQ'), p.question || '題目準備中', 'q');
    const sh = $('sHint'), ht = p.hint ? '提示：' + p.hint : '';
    if (sh.textContent !== ht) { sh.textContent = ht; if (ht && !hintPlayed) { hintPlayed = true; tone([784, 988], .12); } }
    sh.hidden = !ht; if (!ht) hintPlayed = false;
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
      G.setBi($('oName'), p.answer || '', 'a');
      const who = $('oWho'); who.textContent = '';
      if (st === 'won') { const b = document.createElement('b'); b.textContent = p.winner; who.append(b, ' 答對了！'); }
      else who.textContent = '沒有人猜到！';
    } else w.hidden = true;
    const bd = $('sBoard'); bd.hidden = !p.board;
    if (p.board) renderBoard(p); else { boardSig = null; clearReveal(); }
    tick();
  }
  /* 排行榜：總排名由後往前揭曉 */
  let boardSig = null, timers = [];
  const clearReveal = () => { timers.forEach(clearTimeout); timers = []; $('bDrum').hidden = true; stopBoardMusic(); };
  function renderBoard(p) {
    const rows = (p.leaders || []).slice(0, 8);   // 只公布前 8 名
    const sig = (p.final ? 'F' : 'B') + JSON.stringify(rows);
    if (sig === boardSig) return;                         // 內容沒變就不重畫，動畫才不會重來
    const animate = p.final && !(boardSig && boardSig[0] === 'F');
    boardSig = sig; clearReveal();
    $('bTitle').textContent = p.final ? '總排名' : '目前排行榜';
    $('bThanks').hidden = !p.final;
    $('sBoard').querySelector('.board').classList.toggle('final', !!p.final);
    const list = $('bList'); list.innerHTML = '';
    if (!rows.length) { const li = document.createElement('li'); li.className = 'none'; li.textContent = '還沒有人得分'; list.appendChild(li); }
    let rank = 0, prev = null; const lis = [];
    rows.forEach((r, i) => {
      if (r.score !== prev) { rank = i + 1; prev = r.score; }
      const li = document.createElement('li'); if (rank <= 3) li.className = 'r' + rank; li.dataset.rank = rank;
      const a = document.createElement('span'); a.className = 'rk'; a.textContent = rank;
      const nm = document.createElement('span'); nm.className = 'nm'; nm.textContent = r.name;
      const pt = document.createElement('span'); pt.className = 'pt'; pt.textContent = r.score + ' 分';
      li.append(a, nm, pt); list.appendChild(li); lis.push(li);
    });
    if (!animate || !lis.length) return;
    // 由後往前：第 4 名以後先一起出現 → 第 3 名 → 第 2 名 → 「冠軍是……」 → 冠軍＋彩帶
    lis.forEach(li => li.classList.add('hide')); $('bThanks').classList.add('hide');
    const at = (ms, fn) => timers.push(setTimeout(fn, ms));
    const show = test => lis.filter(li => test(+li.dataset.rank)).forEach(li => li.classList.remove('hide'));
    const ranks = [...new Set(lis.map(li => +li.dataset.rank))];
    let t = 800;
    if (ranks.some(r => r > 3)) { at(t, () => show(r => r > 3)); t += 1600; }
    [3, 2].forEach(r => { if (ranks.includes(r)) { at(t, () => { show(x => x === r); tone([659], 0); }); t += 2000; } });
    at(t, () => { $('bDrum').hidden = false; }); t += 2200;
    startBoardMusic(t + 8000, t);
    at(t, () => { $('bDrum').hidden = true; show(r => r === 1); celebrate(true); });
    at(t + 1800, () => $('bThanks').classList.remove('hide'));
  }

  let lastTick = -1, autoSent = null, autoWait = 0;
  function tick() {
    if (!pub) return;
    const st = pub.status, timed = st === 'open' && pub.ends_at, sec = timed ? secondsLeft(pub.ends_at) : 0, urgent = timed && sec <= 10;
    const tm = $('sTimer');
    tm.className = 's-timer' + (timed ? (urgent ? ' urgent' : '') : ' off');
    const autoSec = st === 'idle' && pub.auto_start_at ? secondsLeft(pub.auto_start_at) : null;
    tm.textContent = timed ? fmt(sec) : st === 'open' ? '不限時' : autoSec !== null ? `${autoSec} 秒後開始` : STATUS[st];
    // 備援：平板沒有自動開始的話，投影幕晚 2 秒幫忙開始（資料庫只會開始一次）
    if (autoSec === 0 && pub.auto_start_at && autoSent !== pub.round) {
      if (!autoWait) autoWait = setTimeout(() => { autoWait = 0; autoSent = pub.round; rpc('game_admin_start').catch(() => {}); }, 2000);
    }
    $('sBar').classList.toggle('urgent', !!urgent);
    $('sBar').firstElementChild.style.width = timed ? Math.min(100, sec / pub.seconds * 100) + '%' : (st === 'open' ? '100%' : '0');
    if (timed && sec <= 5 && sec > 0 && sec !== lastTick) { lastTick = sec; tone([880], 0); }
  }
  setInterval(tick, 250);

  /* 音效 */
  let actx = null;
  // 自訂音效：答對＝correct.mp3，冠軍揭曉＝champion.mp3；背景音樂＝bgm.mp3（循環播放）
  // 用 Web Audio 播放：按「開啟音效」後就能在任何時間播，不會被瀏覽器擋下
  const SFX_SRC = { correct: 'sounds/correct.mp3', champion: 'sounds/champion.mp3', bgm: 'sounds/bgm.mp3', board: 'sounds/board.mp3' };
  const SFX_VOL = { correct: 0.6, champion: 1 };
  const BGM_VOL = 0.12, BGM_DUCK = 0.04;          // 背景音樂平常的音量／音效播放時壓低的音量
  const BGM_LOOP_END = 107.7;                     // 音樂最後約 0.8 秒是靜音，循環時跳過
  const buffers = {}; let curSfx = null, bgmSrc = null, bgmGain = null, bgmOn = true, duckT = 0;
  async function loadSfx() {
    for (const [k, u] of Object.entries(SFX_SRC)) {
      if (buffers[k] || !actx) continue;
      try { const ab = await (await fetch(u)).arrayBuffer(); buffers[k] = await new Promise((res, rej) => actx.decodeAudioData(ab, res, rej)); } catch (e) {}
      if (k === 'bgm') startBgm();
    }
  }
  function stopSfx() { if (curSfx) { try { curSfx.stop(); } catch (e) {} curSfx = null; } }
  function playSfx(name) {
    if (!actx || !buffers[name]) return;
    if (actx.state === 'suspended') actx.resume();
    stopSfx();
    const src = actx.createBufferSource(), g = actx.createGain();
    g.gain.value = SFX_VOL[name]; src.buffer = buffers[name]; src.connect(g).connect(actx.destination); src.start(); curSfx = src;
    // 音效播放時把背景音樂壓低，播完再慢慢回來
    if (bgmGain && !bgmHold) {
      const now = actx.currentTime; clearTimeout(duckT);
      bgmGain.gain.cancelScheduledValues(now); bgmGain.gain.setTargetAtTime(BGM_DUCK, now, 0.12);
      duckT = setTimeout(() => { if (bgmGain && actx && !bgmHold) bgmGain.gain.setTargetAtTime(BGM_VOL, actx.currentTime, 0.5); }, buffers[name].duration * 1000);
    }
  }
  function startBgm() {
    if (!actx || !bgmOn || !buffers.bgm || bgmSrc) return;
    bgmGain = actx.createGain(); bgmGain.gain.setValueAtTime(0, actx.currentTime); bgmGain.gain.setTargetAtTime(BGM_VOL, actx.currentTime, 0.8);
    bgmSrc = actx.createBufferSource(); bgmSrc.buffer = buffers.bgm; bgmSrc.loop = true;
    bgmSrc.loopEnd = Math.min(BGM_LOOP_END, buffers.bgm.duration);
    bgmSrc.connect(bgmGain).connect(actx.destination); bgmSrc.start();
  }
  // 總排名音樂：揭曉開始時播放，跟冠軍掌聲一起持續到彩帶結束（期間背景音樂先淡出）
  const BOARD_VOL = 0.5, BOARD_UNDER = 0.35, BOARD_LOOP_END = 13.0;
  let boardSrc = null, boardT = 0, bgmHold = false;
  function restoreBgm() { if (bgmGain && actx && !bgmHold) bgmGain.gain.setTargetAtTime(BGM_VOL, actx.currentTime, 0.6); }
  function startBoardMusic(endMs, champMs) {
    if (!actx || !buffers.board) return;
    stopBoardMusic();
    bgmHold = true;
    const now = actx.currentTime, champ = now + champMs / 1000, end = now + endMs / 1000;
    if (bgmGain) { bgmGain.gain.cancelScheduledValues(now); bgmGain.gain.setTargetAtTime(0, now, 0.3); }
    const g = actx.createGain();
    g.gain.setValueAtTime(BOARD_VOL, now);
    g.gain.setValueAtTime(BOARD_VOL, champ); g.gain.linearRampToValueAtTime(BOARD_UNDER, champ + 0.4);   // 冠軍掌聲出來時稍微讓一下
    g.gain.setValueAtTime(BOARD_UNDER, Math.max(champ + 0.5, end - 1.5)); g.gain.linearRampToValueAtTime(0, end);   // 彩帶結束時淡出
    const src = actx.createBufferSource(); src.buffer = buffers.board; src.loop = true;
    src.loopEnd = Math.min(BOARD_LOOP_END, buffers.board.duration);
    src.connect(g).connect(actx.destination); src.start(now); src.stop(end + 0.1); boardSrc = src;
    boardT = setTimeout(() => { boardSrc = null; bgmHold = false; restoreBgm(); }, endMs + 200);
  }
  function stopBoardMusic() {
    clearTimeout(boardT);
    if (boardSrc) { try { boardSrc.stop(); } catch (e) {} boardSrc = null; }
    if (bgmHold) { bgmHold = false; restoreBgm(); }
  }
  function stopBgm() { if (bgmSrc) { try { bgmSrc.stop(); } catch (e) {} bgmSrc = null; bgmGain = null; } }
  function soundLabels() {
    $('btnSound').textContent = actx ? '音效：開' : '開啟音效'; $('btnSound').classList.toggle('on', !!actx);
    $('btnBgm').textContent = bgmOn ? '背景音樂：開' : '背景音樂：關'; $('btnBgm').classList.toggle('on', !!(actx && bgmOn));
  }
  $('btnSound').onclick = () => {
    try {
      if (actx) { stopSfx(); stopBgm(); stopBoardMusic(); actx.close(); actx = null; }
      else { actx = new (window.AudioContext || window.webkitAudioContext)(); actx.resume(); tone([523, 659, 784], .09); loadSfx(); }
    } catch (e) { actx = null; }
    soundLabels();
  };
  $('btnBgm').onclick = () => {
    bgmOn = !bgmOn;
    if (bgmOn) { if (!actx) { $('btnSound').click(); return; } startBgm(); } else stopBgm();
    soundLabels();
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
  function celebrate(big) {
    playSfx(big ? 'champion' : 'correct');
    if (reduce) return;
    const c = $('confetti'), r = c.getBoundingClientRect(); if (!r.width) return;
    c.width = r.width; c.height = r.height;
    const x = c.getContext('2d'), cols = ['#A98236', '#5C6838', '#A4523E', '#D9C08A', '#869061', '#fff'];
    const ps = Array.from({ length: big ? 320 : 160 }, () => ({ x: Math.random() * c.width, y: -20 - Math.random() * c.height * .5, vx: (Math.random() - .5) * 2, vy: 2 + Math.random() * 3, w: 5 + Math.random() * 7, h: 7 + Math.random() * 9, a: Math.random() * 6, va: (Math.random() - .5) * .3, c: cols[Math.floor(Math.random() * cols.length)] }));
    const t0 = performance.now();
    (function frame(t) {
      x.clearRect(0, 0, c.width, c.height);
      ps.forEach(p => { p.x += p.vx; p.y += p.vy; p.a += p.va; x.save(); x.translate(p.x, p.y); x.rotate(p.a); x.fillStyle = p.c; x.fillRect(-p.w / 2, -p.h / 2, p.w, p.h); x.restore(); });
      if (t - t0 < (big ? 8000 : 4400)) requestAnimationFrame(frame); else x.clearRect(0, 0, c.width, c.height);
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
