"""本機安全測試：模擬 4 種身分（管理員、陌生登入者、賓客 anon、另一位賓客）"""
import subprocess, json, time, sys

DB = ['psql', '-h', '/tmp/pg', '-p', '5544', '-U', 'postgres', '-d', 't', '-v', 'ON_ERROR_STOP=1', '-tA', '-q']
ADMIN = 'aaaaaaaa-0000-0000-0000-000000000001'
STRANGER = 'bbbbbbbb-0000-0000-0000-000000000002'
results = []

def run(sql, role='postgres', sub='', topic=''):
    pre = ''
    if role != 'postgres':
        pre = f"set local role {role}; set local request.jwt.claim.sub = '{sub}'; set local realtime.topic = '{topic}';"
    p = subprocess.run(DB + ['-c', f'begin; {pre} {sql}; commit;'], capture_output=True, text=True)
    return p.returncode == 0, (p.stdout.strip() if p.returncode == 0 else p.stderr.strip())

def check(name, cond, detail=''):
    results.append((name, bool(cond)))
    print(('PASS ' if cond else 'FAIL ') + name + ('' if cond else f'  → {detail}'))

def expect_err(name, sql, role, sub='', topic='', contains=None):
    ok, out = run(sql, role, sub, topic)
    check(name, (not ok) and (contains is None or contains in out), out)

def j(sql, role='anon', sub=''):
    ok, out = run(f'select {sql}', role, sub)
    if not ok: return {'_err': out}
    return json.loads(out.splitlines()[-1])

anon = ('anon', '')
adm = ('authenticated', ADMIN)
stg = ('authenticated', STRANGER)

# ---------- 資料表直接讀寫 ----------
for t in ['game_questions', 'game_players', 'game_guesses', 'game_state', 'game_admins']:
    expect_err(f'賓客不能直接讀 {t}', f'select * from public.{t}', *anon, contains='permission denied')
expect_err('賓客不能新增題目', "insert into public.game_questions(question) values ('x')", *anon, contains='permission denied')
expect_err('賓客不能改遊戲狀態', "update public.game_state set status='won'", *anon, contains='permission denied')
expect_err('賓客不能改分數', "update public.game_players set score=99", *anon, contains='permission denied')
ok, out = run('select count(*) from public.game_questions', *stg)
check('陌生登入者看不到題目和答案（0 筆）', ok and out.splitlines()[-1] == '0', out)
ok, out = run('select count(*) from public.game_state', *stg)
check('陌生登入者看不到遊戲狀態（0 筆）', ok and out.splitlines()[-1] == '0', out)
expect_err('陌生登入者不能新增題目', "insert into public.game_questions(question) values ('x')", *stg, contains='row-level security')
expect_err('陌生登入者不能開始遊戲', 'select public.game_admin_start()', *stg, contains='權限不足')
expect_err('陌生登入者不能重設遊戲', 'select public.game_admin_reset()', *stg, contains='權限不足')
expect_err('陌生登入者不能存畫布', "select public.game_admin_save_strokes('[]')", *stg, contains='權限不足')
expect_err('管理員也讀不到玩家密鑰', 'select secret from public.game_players', *adm, contains='permission denied')
expect_err('管理員不能改題目 id', "update public.game_questions set id = gen_random_uuid()", *adm, contains='permission denied')
expect_err('管理員不能直接改分數', "update public.game_players set score = 5", *adm, contains='permission denied')
expect_err('管理員不能直接改遊戲狀態', "update public.game_state set status='won'", *adm, contains='permission denied')
expect_err('題目太長會被擋', "insert into public.game_questions(question) values (repeat('長', 81))", *adm, contains='check')
expect_err('空白答案會被擋', "insert into public.game_questions(question, answers) values ('q', array[''])", *adm, contains='check')
ok, out = run('select count(*) from public.game_questions', *adm)
check('管理員看得到題目', ok and out.splitlines()[-1] == '3', out)

# ---------- 函式權限 ----------
for f in ['game_admin_start()', 'game_admin_reset()', 'game_admin_next()', "game_admin_save_strokes('[]')",
          'game_admin_mark(1)', 'game_admin_board(true)', 'game_admin_set_seconds(5)', "game_norm('a')",
          "game_is_correct('a', array['a'])", 'game_current_question()']:
    expect_err(f'賓客不能呼叫 {f.split("(")[0]}', f'select public.{f}', *anon, contains='permission denied')

# ---------- 遊戲流程 ----------
run('select public.game_admin_reset()', *adm)
st = j('public.game_public_state()')
check('等待中：賓客看得到題目', st.get('question') == '新郎新娘第一次約會的地點？', st)
check('等待中：賓客拿不到答案', st.get('answer') is None, st)
check('名字空白會被擋', j("public.game_join('   ')").get('reason') == 'bad_name')
check('名字超過 12 字會被擋', j("public.game_join('一二三四五六七八九十一二三')").get('reason') == 'bad_name')
p1 = j("public.game_join('心萱')"); p2 = j("public.game_join('哲鳴')")
check('賓客可以加入', p1.get('ok') and p2.get('ok'), p1)
sub = lambda p, t, secret=None: j(f"public.game_submit('{p['id']}', '{secret or p['secret']}', '{t}')")
check('還沒開始不能作答', sub(p1, '夜市').get('reason') == 'closed')
run('select public.game_admin_set_seconds(90)', *adm)
ok, out = run('select public.game_admin_start()', *adm); check('管理員可以開始搶答', ok, out)
check('搶答中：賓客仍拿不到答案', j('public.game_public_state()').get('answer') is None)
check('密鑰錯誤不能冒名作答', sub(p1, '淡水', secret='00000000-0000-0000-0000-000000000000').get('reason') == 'no_player')
r = sub(p1, '夜市'); check('答錯會記錄', r.get('ok') and r.get('correct') is False, r)
check('1.2 秒內連送會被擋', sub(p1, '淡水').get('reason') == 'too_fast')
check('答案超過 20 字會被擋', sub(p2, 'x' * 21).get('reason') == 'bad_text')
time.sleep(1.3)
r = sub(p1, '淡 水，老街附近！'); check('全形、空格、標點、包含答案都算對', r.get('first') is True, r)
st = j(f"public.game_public_state('{p1['id']}')")
check('答對後狀態變成 won 並公布答案', st.get('status') == 'won' and st.get('answer') == '淡水老街' and st.get('winner') == '心萱', st)
check('答對的人得 1 分', st.get('my_score') == 1, st)
r = sub(p2, '淡水'); check('慢一步：已結束不能再搶', r.get('reason') == 'closed', r)
ok, out = run('select count(*) from public.game_guesses where is_correct', *adm)
check('只有一個人被記成答對', out.splitlines()[-1] == '1', out)

run('select public.game_admin_next()', *adm)
st = j('public.game_public_state()')
check('下一題：回到等待並換題', st.get('status') == 'idle' and st.get('index') == 2 and st.get('answer') is None, st)
run('select public.game_admin_set_seconds(1)', *adm); run('select public.game_admin_start()', *adm)
time.sleep(1.3)
st = j('public.game_public_state()')
check('時間到：賓客看到已公布與答案', st.get('status') == 'revealed' and st.get('time_up') and st.get('answer') == '小籠包', st)
check('時間到後不能再作答', sub(p2, '小籠包').get('reason') == 'closed')
run('select public.game_admin_set_seconds(90)', *adm)

# 人工判定
run('select public.game_admin_next()', *adm); run('select public.game_admin_start()', *adm)
sub(p2, '日本的京都'); time.sleep(1.3)
ok, gid = run('select id from public.game_guesses order by id desc limit 1', *adm)
gid = gid.splitlines()[-1]
expect_err('陌生登入者不能人工判定', f'select public.game_admin_mark({gid})', *stg, contains='權限不足')
run(f'select public.game_admin_mark({gid})', *adm)
st = j(f"public.game_public_state('{p2['id']}')")
check('人工判定後算答對、得 1 分', st.get('status') == 'won' and st.get('winner') == '哲鳴' and st.get('my_score') == 1, st)
ok, gid1 = run('select id from public.game_guesses order by id limit 1', *adm)
run(f"select public.game_admin_mark({gid1.splitlines()[-1]})", *adm)
check('別題的答案不能被判定', j(f"public.game_public_state('{p1['id']}')").get('my_score') == 1)

# 排行榜
run('select public.game_admin_next()', *adm)
st = j('public.game_public_state()')
check('最後一題後顯示總排名', st.get('board') and st.get('final') and len(st.get('leaders') or []) == 2, st)
run('select public.game_admin_board(false)', *adm)
check('關閉排行榜', not j('public.game_public_state()').get('board'))

# 改名字
check('密鑰錯誤不能改別人名字', j(f"public.game_rename('{p1['id']}', '00000000-0000-0000-0000-000000000000', 'X')").get('reason') == 'no_player')
j(f"public.game_rename('{p1['id']}', '{p1['secret']}', 'Shenny')")
ok, out = run("select name || ':' || score from public.game_players where id = '" + p1['id'] + "'", *adm)
check('改名字後分數保留', out.splitlines()[-1] == 'Shenny:1', out)

# 畫布
expect_err('畫布格式錯誤會被擋', "select public.game_admin_save_strokes('{}')", *adm, contains='格式錯誤')
ok, out = run("select public.game_admin_save_strokes('[{\"id\":1}]')", *adm); check('管理員可以存畫布', ok, out)

# 即時頻道
expect_err('賓客不能送畫筆訊息', "insert into realtime.messages(topic, payload) values ('game-draw', '{}')", 'anon', '', 'game-draw', contains='row-level security')
expect_err('陌生登入者不能送畫筆訊息', "insert into realtime.messages(topic, payload) values ('game-draw', '{}')", *stg, topic='game-draw', contains='row-level security')
ok, out = run("insert into realtime.messages(topic, payload) values ('game-draw', '{}')", *adm, topic='game-draw'); check('管理員可以送畫筆訊息', ok, out)
ok, out = run('select count(*) from realtime.messages', *stg, topic='game-draw')
check('陌生登入者收不到畫筆訊息', ok and out.splitlines()[-1] == '0', out)
expect_err('管理員不能送到別的頻道', "insert into realtime.messages(topic, payload) values ('other', '{}')", *adm, topic='other', contains='row-level security')

# 提示
run('select public.game_admin_board(false)', *adm)
run("update public.game_questions set hint = '在新北市' where position = 1")
run('select public.game_admin_reset()', *adm); run('select public.game_admin_set_seconds(90)', *adm)
run('select public.game_admin_start()', *adm)
st = j('public.game_public_state()')
check('提示：時間還多時不會出現', st.get('hint') is None, st)
expect_err('賓客不能叫出提示', 'select public.game_admin_hint()', *anon, contains='permission denied')
expect_err('陌生登入者不能叫出提示', 'select public.game_admin_hint()', *stg, contains='權限不足')
run('select public.game_admin_hint()', *adm)
check('提示：新人按下後出現自訂提示', j('public.game_public_state()').get('hint') == '在新北市')
check('提示出現時仍拿不到答案', j('public.game_public_state()').get('answer') is None)
run('select public.game_admin_next()', *adm)
check('換題後提示收起來', j('public.game_public_state()').get('hint') is None)
run('select public.game_admin_set_seconds(2)', *adm); run('select public.game_admin_start()', *adm)
time.sleep(1.1)
st = j('public.game_public_state()')
check('提示：倒數剩一半（短題目）自動出現字數提示', st.get('hint') == '□□□（3 個字）', st)
run('select public.game_admin_set_seconds(90)', *adm)
expect_err('提示太長會被擋', "update public.game_questions set hint = repeat('長', 41)", *adm, contains='check')

# 同名重新加入
run('select public.game_admin_reset()', *adm)
a1 = j("public.game_join('Amy')"); a2 = j("public.game_join('  amy ')")
check('同名（不分大小寫）重新加入會拿回原本的玩家', a1.get('id') == a2.get('id') and a2.get('rejoined') is True, (a1, a2))
b1 = j("public.game_join('Ben')")
check('不同名字還是不同玩家', b1.get('id') != a1.get('id'))
ok, out = run('select count(*) from public.game_players', *adm)
check('同名不會多出一個玩家', out.splitlines()[-1] == '2', out)

# 自動開始
run('select public.game_admin_next()', *adm)
st = j('public.game_public_state()')
check('按下一題後會排定 10 秒後自動開始', st.get('status') == 'idle' and st.get('auto_start_at') is not None, st)
expect_err('賓客不能取消自動開始', 'select public.game_admin_cancel_auto()', *anon, contains='permission denied')
expect_err('陌生登入者不能取消自動開始', 'select public.game_admin_cancel_auto()', *stg, contains='權限不足')
run('select public.game_admin_cancel_auto()', *adm)
check('新人可以取消自動開始', j('public.game_public_state()').get('auto_start_at') is None)
run('select public.game_admin_next()', *adm); run('select public.game_admin_start()', *adm)
st = j('public.game_public_state()')
check('開始搶答後自動開始時間清掉', st.get('status') == 'open' and st.get('auto_start_at') is None, st)

# 重設
run('select public.game_admin_reset()', *adm)
st = j(f"public.game_public_state('{p1['id']}')")
check('重設後玩家清空、回到第一題', st.get('player_ok') is False and st.get('index') == 1 and st.get('status') == 'idle', st)
ok, out = run('select count(*) from public.game_questions', *adm)
check('重設不會刪題目', out.splitlines()[-1] == '3', out)

passed = sum(1 for _, ok in results if ok)
print(f'\n{passed}/{len(results)} PASS')
sys.exit(0 if passed == len(results) else 1)
