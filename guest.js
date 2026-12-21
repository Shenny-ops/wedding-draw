/* 賓客手機 */
{
  const { $, rpc, err, net, syncClock, secondsLeft } = G;
  const KEY = 'wdg-player';
  let me = null, st = null, lastSend = 0, hist = { round: null, items: [] }, busy = false;

  try { me = JSON.parse(localStorage.getItem(KEY)); } catch (e) {}
  try { hist = JSON.parse(localStorage.getItem(KEY + '-hist')) || hist; } catch (e) {}
  const saveMe = () => { try { me ? localStorage.setItem(KEY, JSON.stringify(me)) : localStorage.removeItem(KEY); } catch (e) {} };
  const saveHist = () => { try { localStorage.setItem(KEY + '-hist', JSON.stringify(hist)); } catch (e) {} };
  const msg = (t, cls) => { const m = $('pMsg'); m.textContent = t; m.className = 'p-msg ' + (cls || ''); };

  function showScreen() {
    $('pJoin').hidden = !!me; $('pGame').hidden = !me;
    if (me) $('pName').textContent = me.name;
  }

  /* 加入 */
  $('pJoinForm').onsubmit = async e => {
    e.preventDefault();
    const n = $('pNick').value.trim();
    if (!n) { $('pJoinMsg').textContent = '先填你的名字喔'; $('pNick').focus(); return; }
    $('pJoinBtn').disabled = true; $('pJoinMsg').textContent = '';
    try {
      const r = await rpc('game_join', { p_name: n });
      if (!r.ok) { $('pJoinMsg').textContent = r.reason === 'full' ? '人數已滿' : '名字要 1～12 個字'; return; }
      me = { id: r.id, secret: r.secret, name: r.name }; saveMe(); showScreen(); poll();
      if (r.rejoined) msg(`歡迎回來，${r.name}！分數已經幫你接上`, 'ok');
    } catch (e2) { $('pJoinMsg').textContent = err(e2); }
    finally { $('pJoinBtn').disabled = false; }
  };

  /* 改名字 */
  const renaming = on => { $('pAs').hidden = on; $('pRenameForm').hidden = !on; if (on) { $('pNewName').value = me.name; $('pNewName').focus(); $('pNewName').select(); } };
  $('pRename').onclick = () => renaming(true);
  $('pRenameCancel').onclick = () => renaming(false);
  $('pRenameForm').onsubmit = async e => {
    e.preventDefault();
    const n = $('pNewName').value.trim(); if (!n) { $('pNewName').focus(); return; }
    try {
      const r = await rpc('game_rename', { p_id: me.id, p_secret: me.secret, p_name: n });
      if (r.ok) { me.name = r.name; saveMe(); showScreen(); renaming(false); }
      else if (r.reason === 'no_player') { kicked(); }
      else msg('名字要 1～12 個字', 'no');
    } catch (e2) { msg(err(e2), 'no'); }
  };

  function kicked() { me = null; saveMe(); hist = { round: null, items: [] }; saveHist(); showScreen(); $('pJoinMsg').textContent = '遊戲已重新開始，請再輸入一次名字'; }

  /* 作答 */
  $('pForm').onsubmit = async e => {
    e.preventDefault();
    const v = $('pInput').value.trim(); if (!v || busy) return;
    if (Date.now() - lastSend < 1500) { msg('慢一點～每 1.5 秒可以送一次', 'no'); return; }
    lastSend = Date.now(); busy = true; $('pSend').disabled = true;
    try {
      const r = await rpc('game_submit', { p_id: me.id, p_secret: me.secret, p_text: v });
      if (!r.ok) {
        if (r.reason === 'no_player') { kicked(); return; }
        msg({ closed: '這一題還沒開始或已經結束了', too_fast: '慢一點～每 1.5 秒可以送一次', bad_text: '答案最多 20 個字' }[r.reason] || '沒有送出成功', 'no');
      } else {
        $('pInput').value = '';
        if (r.first) msg('答對了！你是第一個！', 'ok');
        else if (r.correct) msg('答對了，可惜慢了一步', 'no');
        else msg('不對喔，再猜猜看！', 'no');
        if (st && hist.round !== st.round) hist = { round: st.round, items: [] };
        hist.items.unshift({ text: v, res: r.first ? '搶答成功' : r.correct ? '慢了一步' : '不對', hit: r.first });
        hist.items = hist.items.slice(0, 5); saveHist(); renderHist();
      }
      poll();
    } catch (e2) { msg(err(e2), 'no'); }
    finally { busy = false; render(); }
  };

  function renderHist() {
    const h = $('pHist'); h.innerHTML = '';
    if (!st || hist.round !== st.round) return;
    hist.items.forEach(x => {
      const li = document.createElement('li'); if (x.hit) li.className = 'hit';
      const a = document.createElement('div'); a.textContent = x.text;
      const s = document.createElement('span'); s.textContent = x.res;
      li.append(a, s); h.appendChild(li);
    });
  }

  /* 畫面 */
  let lastRound = null, finalAt = 0;
  function render() {
    if (!st || !me) return;
    const s = st, open = s.status === 'open';
    $('pNo').textContent = s.total ? `第 ${s.index} / ${s.total} 題` : '';
    G.setBi($('pQ'), s.question || '新人準備中…', 'q');
    $('pHint').hidden = !s.hint; $('pHint').textContent = s.hint ? '提示：' + s.hint : '';
    $('pScore').textContent = (s.my_score || 0) + ' 分';
    const ps = $('pState'); ps.className = 'p-state' + (s.status === 'won' ? ' won' : '');
    if (s.board && s.final) { if (!finalAt) finalAt = Date.now(); } else finalAt = 0;
    const revealing = finalAt && Date.now() - finalAt < 11000;   // 投影幕揭曉完才在手機顯示排名
    ps.textContent = s.board && s.final ? (revealing ? '總排名揭曉中，快看投影幕！' : '遊戲結束，謝謝你一起玩！')
      : s.status === 'idle' ? (s.auto_start_at ? '馬上就要開始了，準備好！' : '等新人開始畫，準備好！')
      : open ? '看投影幕，猜到就快打！'
      : s.status === 'won' ? `${s.winner} 搶答成功！答案：${s.answer || ''}`
      : `${s.time_up ? '時間到！' : ''}答案是「${s.answer || ''}」`;
    $('pInput').disabled = !open; $('pSend').disabled = !open || busy;
    if (lastRound !== s.round) { if (lastRound !== null) msg(''); lastRound = s.round; renderHist(); }
    const lb = $('pLeaders'); lb.hidden = !(s.board && s.leaders && s.leaders.length) || !!revealing;
    if (!lb.hidden) {
      lb.innerHTML = '';
      s.leaders.slice(0, 8).forEach((r, i) => { const li = document.createElement('li'); if (r.name === me.name) li.className = 'me';
        const a = document.createElement('span'); a.textContent = `${i + 1}. ${r.name}`; const b = document.createElement('span'); b.textContent = r.score + ' 分';
        li.append(a, b); lb.appendChild(li); });
    }
    tick();
  }
  function tick() {
    const pt = $('pTime');
    if (st && st.status === 'open' && st.ends_at) {
      const sec = secondsLeft(st.ends_at);
      pt.textContent = `剩 ${sec} 秒`; pt.className = sec <= 10 ? 'urgent' : '';
      if (sec <= 0) { $('pInput').disabled = $('pSend').disabled = true; }
    } else { pt.textContent = ''; }
  }
  setInterval(tick, 250);

  /* 定時更新（不用即時連線，減輕負擔） */
  let timer = 0, fails = 0;
  async function poll() {
    clearTimeout(timer);
    if (!me) return;
    try {
      const s = await rpc('game_public_state', { p_player: me.id });
      fails = 0; net('');
      syncClock(s.now);
      if (!s.player_ok) { kicked(); return; }
      st = s; render();
    } catch (e) { fails++; if (fails >= 2) net(err(e)); }
    if (!document.hidden) timer = setTimeout(poll, 2200 + Math.random() * 800);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
  addEventListener('online', poll);

  showScreen();
  if (me) poll();
}
