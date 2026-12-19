/* 婚禮你畫我猜：共用程式 */
(function () {
  const C = window.GAME_CONFIG || {};
  const $ = id => document.getElementById(id);

  function fatal(msg) {
    document.body.innerHTML = '';
    const d = document.createElement('div'); d.className = 'fatal'; d.textContent = msg;
    document.body.appendChild(d);
    throw new Error(msg);
  }

  // 防呆：不能放秘密金鑰
  const key = String(C.key || '');
  let looksSecret = /^sb_secret_/.test(key);
  if (key.split('.').length === 3) {
    try { looksSecret = looksSecret || /service_role/.test(atob(key.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (e) {}
  }
  if (looksSecret) fatal('設定檔裡放的是「秘密金鑰」，網站已停止。請立刻到 Supabase 輪替這把金鑰，並改用 Publishable key。');
  if (!C.url || /YOUR-PROJECT/.test(C.url) || !key || /XXXX/.test(key)) fatal('還沒設定 Supabase 連線（config.js）。');
  if (!window.supabase) fatal('網路不穩，程式沒有載入成功。請重新整理頁面。');

  const sb = window.supabase.createClient(C.url, key, {
    auth: { persistSession: true, autoRefreshToken: true, storageKey: 'wdg-auth' },
  });

  // 錯誤訊息轉中文
  function err(e) {
    const m = String((e && (e.message || e.error_description || e.msg)) || e || '');
    const code = e && e.code;
    if (!navigator.onLine || /Failed to fetch|NetworkError|Load failed|network/i.test(m)) return '網路中斷，正在重新連線…';
    if (/Invalid login credentials/i.test(m)) return 'Email 或密碼不對';
    if (code === '42501' || /權限不足|permission denied|row-level security/i.test(m)) return '權限不足';
    if (code === 'PGRST202' || code === '42P01' || code === '42883' || /Could not find the function|does not exist/i.test(m)) return '資料庫還沒更新：請先在 Supabase 執行最新的 SQL';
    if (/還沒有題目/.test(m)) return '還沒有題目，請先到題目設定新增';
    return '發生錯誤：' + m.slice(0, 80);
  }

  // 網路狀態小提示
  let netEl = null;
  function net(msg) {
    if (!msg) { if (netEl) { netEl.remove(); netEl = null; } return; }
    if (!netEl) { netEl = document.createElement('div'); netEl.className = 'netbar'; document.body.appendChild(netEl); }
    netEl.textContent = msg;
  }

  async function rpc(fn, args) {
    const { data, error } = await sb.rpc(fn, args || {});
    if (error) throw error;
    return data;
  }

  // 管理員登入關卡
  async function requireAdmin(title, onReady) {
    const gate = document.createElement('div');
    gate.innerHTML = `<form class="card login" autocomplete="on">
        <h1></h1><p>新人專用，請用管理帳號登入</p>
        <input class="field" type="email" name="email" placeholder="Email" autocomplete="username" required>
        <input class="field" type="password" name="password" placeholder="密碼" autocomplete="current-password" required>
        <button class="btn primary">登入</button><div class="msg"></div></form>`;
    gate.querySelector('h1').textContent = title;
    const form = gate.querySelector('form'), msg = gate.querySelector('.msg');

    async function check() {
      const { data, error } = await sb.from('game_state').select('id').maybeSingle();
      if (error) throw error;
      return !!data;
    }
    async function enter(session) {
      try {
        if (!(await check())) { msg.textContent = '這個帳號沒有管理權限'; await sb.auth.signOut(); show(); return; }
      } catch (e) { msg.textContent = err(e); show(); return; }
      gate.remove(); document.body.classList.remove('locked');
      try { await sb.realtime.setAuth(session.access_token); } catch (e) {}
      onReady(session);
    }
    function show() { if (!gate.isConnected) document.body.prepend(gate); document.body.classList.add('locked'); }

    form.onsubmit = async e => {
      e.preventDefault(); msg.textContent = '登入中…';
      const fd = new FormData(form);
      const { data, error } = await sb.auth.signInWithPassword({ email: String(fd.get('email')).trim(), password: String(fd.get('password')) });
      form.password.value = '';
      if (error) { msg.textContent = err(error); return; }
      msg.textContent = ''; enter(data.session);
    };
    sb.auth.onAuthStateChange((ev, s) => { if (s && ev === 'TOKEN_REFRESHED') { try { sb.realtime.setAuth(s.access_token); } catch (e) {} } });

    const { data } = await sb.auth.getSession();
    if (data.session) enter(data.session); else show();
  }
  async function logout() { await sb.auth.signOut(); location.reload(); }

  // ---------- 畫布 ----------
  const PAPER = '#FFFEFB';
  function fit(b) {
    const c = b.canvas, r = c.getBoundingClientRect(); if (!r.width) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const w = Math.round(r.width * dpr), h = Math.round(r.height * dpr);
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    redraw(b);
  }
  function drawSeg(b, s, from) {
    const c = b.canvas, x = c.getContext('2d'), p = s.pts; if (!p || !p.length) return;
    x.lineCap = 'round'; x.lineJoin = 'round';
    x.strokeStyle = x.fillStyle = s.erase ? PAPER : s.color;
    x.lineWidth = s.size / 800 * c.width * (s.erase ? 2.2 : 1);
    if (p.length === 1 && from === 0) { x.beginPath(); x.arc(p[0][0] * c.width, p[0][1] * c.height, x.lineWidth / 2, 0, 7); x.fill(); return; }
    const st = Math.max(0, from - 1);
    x.beginPath(); x.moveTo(p[st][0] * c.width, p[st][1] * c.height);
    for (let i = st + 1; i < p.length; i++) x.lineTo(p[i][0] * c.width, p[i][1] * c.height);
    x.stroke();
  }
  function redraw(b) { const c = b.canvas, x = c.getContext('2d'); x.fillStyle = PAPER; x.fillRect(0, 0, c.width, c.height); b.strokes.forEach(s => drawSeg(b, s, 0)); }

  // 伺服器時間差（倒數用）
  let skew = 0;
  function syncClock(serverNow) { if (serverNow) skew = new Date(serverNow).getTime() - Date.now(); }
  const now = () => Date.now() + skew;
  function secondsLeft(endsAt) { return endsAt ? Math.max(0, Math.ceil((new Date(endsAt).getTime() - now()) / 1000)) : 0; }
  const fmt = s => Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');

  // 中英雙語：題目用「 / 」分開；答案是「中文 English」→ 拆成兩行，英文用小字
  function splitBi(text, kind) {
    const t = String(text || '');
    if (kind === 'q') { const i = t.indexOf(' / '); return i > 0 ? [t.slice(0, i), t.slice(i + 3)] : [t, '']; }
    const m = t.match(/^([^A-Za-z]*[^A-Za-z\s])\s+([A-Za-z].*)$/); return m ? [m[1], m[2]] : [t, ''];
  }
  function setBi(el, text, kind) {
    const [zh, en] = splitBi(text, kind);
    el.textContent = zh;
    if (en) { const s = document.createElement('span'); s.className = 'en'; s.textContent = en; el.appendChild(s); }
  }
  window.G = { splitBi, setBi, sb, $, err, net, rpc, requireAdmin, logout, fit, drawSeg, redraw, syncClock, now, secondsLeft, fmt, DRAW_TOPIC: 'game-draw' };
})();
