/* 題目設定 */
{
  const { sb, $, rpc, err } = G;
  let qs = [], curId = null;
  const showErr = t => { $('sErr').textContent = t || ''; };

  const base = new URL('./', location.href).href;
  $('uGuest').textContent = $('uGuest').href = base;
  $('uTablet').textContent = $('uTablet').href = base + 'tablet.html';
  $('uScreen').textContent = $('uScreen').href = base + 'screen.html';
  $('copyGuest').onclick = async () => { try { await navigator.clipboard.writeText(base); $('copyGuest').textContent = '已複製'; } catch (e) { $('copyGuest').textContent = '請手動複製'; } setTimeout(() => $('copyGuest').textContent = '複製', 1500); };

  G.requireAdmin('題目設定', load);
  $('logout').onclick = G.logout;

  async function load() {
    showErr('');
    const [q, s, p] = await Promise.all([
      sb.from('game_questions').select('*').order('position').order('created_at').order('id'),
      sb.from('game_state').select('seconds, question_id').eq('id', 1).single(),
      rpc('game_public_state').catch(() => null),
    ]);
    if (q.error || s.error) { showErr(err(q.error || s.error)); return; }
    qs = q.data; $('setSec').value = s.data.seconds;
    curId = s.data.question_id || (qs[0] && qs[0].id);
    render();
  }

  const parseAns = v => v.split(/[、,，;；\/]/).map(x => x.trim()).filter(Boolean).slice(0, 20);
  function render() {
    const box = $('qList'); box.innerHTML = '';
    if (!qs.length) { box.textContent = '還沒有題目，按下面的「新增題目」開始。'; }
    qs.forEach((q, i) => {
      const d = document.createElement('div'); d.className = 'qitem' + (q.id === curId ? ' cur' : '');
      d.innerHTML = `<div class="qitem-head"><b></b><span class="acts">
          <button class="tbtn" data-a="goto">設為目前這題</button>
          <button class="tbtn" data-a="up" aria-label="上移">↑</button><button class="tbtn" data-a="down" aria-label="下移">↓</button>
          <button class="tbtn" data-a="del">刪除</button></span></div>
        <label>題目</label><input class="field" data-f="question" maxlength="80">
        <label>正確答案（可以填好幾個，用「、」或逗號分開）</label><input class="field" data-f="answers" maxlength="300">
        <div class="hint">比對時會忽略空格、標點、全形半形；答案裡包含任一個就算對。每個答案最多 30 字。</div>
        <label>公布時顯示的答案（可不填，預設用第一個）</label><input class="field" data-f="show_answer" maxlength="40">
        <label>提示（可不填，不填就自動顯示答案的字數，例如「□□□□（4 個字）」）</label><input class="field" data-f="hint" maxlength="40" placeholder="例如：在新北市">
        <div class="hint">倒數剩 30 秒時會自動出現在投影幕和手機上，新人也可以在平板上提早按「顯示提示」。</div>
        <div class="saved"></div>`;
      d.querySelector('b').textContent = `第 ${i + 1} 題` + (q.id === curId ? '（目前這題）' : '');
      d.querySelector('[data-a=goto]').hidden = q.id === curId;
      d.querySelector('[data-f=question]').value = q.question;
      d.querySelector('[data-f=answers]').value = q.answers.join('、');
      d.querySelector('[data-f=show_answer]').value = q.show_answer;
      d.querySelector('[data-f=hint]').value = q.hint || '';
      const saved = d.querySelector('.saved');
      let t = 0;
      d.querySelectorAll('[data-f]').forEach(inp => inp.addEventListener('input', () => {
        saved.textContent = '儲存中…'; clearTimeout(t);
        t = setTimeout(async () => {
          const patch = {
            question: d.querySelector('[data-f=question]').value.trim(),
            answers: parseAns(d.querySelector('[data-f=answers]').value).map(a => a.slice(0, 30)),
            show_answer: d.querySelector('[data-f=show_answer]').value.trim(),
            hint: d.querySelector('[data-f=hint]').value.trim(),
          };
          const { error } = await sb.from('game_questions').update(patch).eq('id', q.id);
          if (error) { saved.textContent = ''; showErr(err(error)); return; }
          Object.assign(q, patch); saved.textContent = '已儲存'; showErr('');
        }, 600);
      }));
      d.querySelectorAll('[data-a]').forEach(b => b.onclick = () => action(b, q, i));
      box.appendChild(d);
    });
  }

  async function action(b, q, i) {
    showErr('');
    const a = b.dataset.a;
    try {
      if (a === 'goto') { await rpc('game_admin_goto', { p_question: q.id }); return load(); }
      if (a === 'del') {
        if (!b.dataset.arm) { b.dataset.arm = 1; b.textContent = '確定刪除？'; b.style.color = 'var(--red)'; setTimeout(() => { delete b.dataset.arm; b.textContent = '刪除'; b.style.color = ''; }, 3000); return; }
        const { error } = await sb.from('game_questions').delete().eq('id', q.id); if (error) throw error;
        return load();
      }
      const j = a === 'up' ? i - 1 : i + 1; if (j < 0 || j >= qs.length) return;
      const order = qs.slice(); [order[i], order[j]] = [order[j], order[i]];
      for (let k = 0; k < order.length; k++) {
        if (order[k].position !== k + 1) { const { error } = await sb.from('game_questions').update({ position: k + 1 }).eq('id', order[k].id); if (error) throw error; }
      }
      return load();
    } catch (e) { showErr(err(e)); }
  }

  $('btnAdd').onclick = async () => {
    const pos = qs.reduce((m, q) => Math.max(m, q.position), 0) + 1;
    const { error } = await sb.from('game_questions').insert({ position: pos, question: '', answers: [], show_answer: '', hint: '' });
    if (error) { showErr(err(error)); return; }
    await load();
    const all = document.querySelectorAll('.qitem'); if (all.length) all[all.length - 1].querySelector('[data-f=question]').focus();
  };

  let secT = 0;
  $('setSec').addEventListener('input', e => {
    clearTimeout(secT);
    secT = setTimeout(async () => {
      const v = Math.max(0, Math.min(600, parseInt(e.target.value, 10) || 0));
      try { await rpc('game_admin_set_seconds', { p_seconds: v }); } catch (x) { showErr(err(x)); }
    }, 500);
  });

  $('btnReset').onclick = async e => {
    const b = e.currentTarget;
    if (!b.classList.contains('danger')) {
      b.classList.add('danger'); b.textContent = '再按一次確認重設（賓客要重新輸入名字）';
      setTimeout(() => { b.classList.remove('danger'); b.textContent = '重設遊戲（清除玩家、答案和分數）'; }, 4000);
      return;
    }
    try { await rpc('game_admin_reset'); b.classList.remove('danger'); b.textContent = '已重設'; load(); }
    catch (x) { showErr(err(x)); }
  };
}
