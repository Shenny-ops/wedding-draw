"""
婚禮你畫我猜：真實 Supabase 壓力測試（只用 Python 標準函式庫）

模擬 100 位賓客：加入遊戲 → 等新人在平板按「開始搶答」→ 30 秒內一直送錯的答案＋定時更新畫面
→（可選）100 人在同一瞬間送出正確答案，確認只有 1 個贏家。

用法：
  python3 tests/load_test.py                      # 只測加入＋亂猜＋更新畫面
  python3 tests/load_test.py --answer 丹堤咖啡     # 最後再測 100 人同時答對
測完請到題目設定頁按「重設遊戲」，清掉「測試01～測試100」這些玩家。
"""
import argparse, json, random, statistics, threading, time, urllib.request, urllib.error
from concurrent.futures import ThreadPoolExecutor

URL = 'https://frrcatvtgcdtfrmjdiel.supabase.co/rest/v1/rpc/'
KEY = 'sb_publishable_DFyhqV1rHjibAtu5Vbmnzw_vFOFrGNq'   # 公開用的 Publishable key，本來就放在網頁裡

lock = threading.Lock()
stats = {}

def rpc(fn, body):
    req = urllib.request.Request(URL + fn, data=json.dumps(body).encode(), method='POST',
                                 headers={'apikey': KEY, 'Authorization': 'Bearer ' + KEY, 'Content-Type': 'application/json'})
    t = time.time()
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            data = json.loads(r.read() or 'null'); ok = True
    except urllib.error.HTTPError as e:
        data = {'http_error': e.code, 'body': e.read()[:200].decode('utf-8', 'replace')}; ok = False
    except Exception as e:
        data = {'error': str(e)}; ok = False
    ms = (time.time() - t) * 1000
    with lock:
        s = stats.setdefault(fn, {'ms': [], 'fail': 0, 'errors': []})
        s['ms'].append(ms)
        if not ok:
            s['fail'] += 1
            if len(s['errors']) < 3: s['errors'].append(data)
    return data

def report(title):
    print(f'\n== {title}')
    for fn, s in stats.items():
        ms = sorted(s['ms'])
        p95 = ms[int(len(ms) * .95) - 1] if ms else 0
        print(f'{fn:20s} 次數 {len(ms):5d}  失敗 {s["fail"]:3d}  平均 {statistics.mean(ms):6.0f} ms  95% 在 {p95:6.0f} ms 內  最慢 {ms[-1]:6.0f} ms')
        for e in s['errors']: print('   錯誤範例：', e)
    stats.clear()

def main():
    ap = argparse.ArgumentParser(); ap.add_argument('--players', type=int, default=100)
    ap.add_argument('--seconds', type=int, default=30); ap.add_argument('--answer')
    a = ap.parse_args()

    print(f'1) {a.players} 位賓客同時加入…')
    with ThreadPoolExecutor(a.players) as ex:
        players = list(ex.map(lambda i: rpc('game_join', {'p_name': f'測試{i:02d}'}), range(1, a.players + 1)))
    players = [p for p in players if isinstance(p, dict) and p.get('ok')]
    report(f'加入：成功 {len(players)} 位')
    if not players: return

    print('\n2) 請在平板按「開始搶答」（等待中…）')
    while True:
        st = rpc('game_public_state', {})
        if isinstance(st, dict) and st.get('status') == 'open': break
        time.sleep(2)
    stats.clear()
    print(f'   開始了！{a.seconds} 秒內每個人約 1.5 秒送一次錯的答案，並每 2.5 秒更新畫面')

    end = time.time() + a.seconds
    def guest(p):
        nxt_poll = time.time() + random.random() * 2.5
        while time.time() < end:
            rpc('game_submit', {'p_id': p['id'], 'p_secret': p['secret'], 'p_text': f'亂猜{random.randint(1, 999)}'})
            if time.time() >= nxt_poll:
                rpc('game_public_state', {'p_player': p['id']}); nxt_poll = time.time() + 2.5
            time.sleep(1.5 + random.random() * .3)
    with ThreadPoolExecutor(len(players)) as ex: list(ex.map(guest, players))
    report('30 秒狂打答案＋更新畫面')

    if a.answer:
        st = rpc('game_public_state', {})
        if st.get('status') != 'open':
            print('\n3) 這一題已經結束了，請在平板按「下一題」→「開始搶答」，或回到同一題重新開始（等待中…）')
            while rpc('game_public_state', {}).get('status') != 'open': time.sleep(2)
        time.sleep(1.5)
        print(f'\n3) {len(players)} 人在同一瞬間送出「{a.answer}」')
        go = threading.Event()
        def racer(p):
            go.wait(); return rpc('game_submit', {'p_id': p['id'], 'p_secret': p['secret'], 'p_text': a.answer})
        with ThreadPoolExecutor(len(players)) as ex:
            futs = [ex.submit(racer, p) for p in players]; time.sleep(1); go.set()
            res = [f.result() for f in futs]
        firsts = sum(1 for r in res if isinstance(r, dict) and r.get('first'))
        report(f'同時答對：搶答成功 {firsts} 位（應該剛好 1 位）')
        print('   狀態：', rpc('game_public_state', {}).get('status'), '／贏家：', rpc('game_public_state', {}).get('winner'))

    print('\n測完記得到題目設定頁按「重設遊戲」，清掉測試玩家。')

if __name__ == '__main__':
    main()
