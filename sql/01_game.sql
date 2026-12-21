-- =========================================================
-- 婚禮你畫我猜：資料庫設定（第 1 步）
-- 可以重複執行：之後有更新，整份重新貼上再按 Run 就好
-- =========================================================

-- ---------- 資料表 ----------

-- 管理員（新人登入用的帳號）
create table if not exists public.game_admins (
  user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

-- 題目
create table if not exists public.game_questions (
  id uuid primary key default gen_random_uuid(),
  position int not null default 0 check (position between 0 and 10000),
  question text not null default '' check (char_length(question) <= 80),
  answers text[] not null default '{}' check (cardinality(answers) <= 20),
  show_answer text not null default '' check (char_length(show_answer) <= 40),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 玩家（賓客）
create table if not exists public.game_players (
  id uuid primary key default gen_random_uuid(),
  secret uuid not null default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 12),
  score int not null default 0 check (score >= 0),
  last_guess_at timestamptz,
  created_at timestamptz not null default now()
);

-- 賓客送出的答案
create table if not exists public.game_guesses (
  id bigint generated always as identity primary key,
  round_id uuid not null,
  question_id uuid references public.game_questions(id) on delete cascade,
  player_id uuid references public.game_players(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 12),
  body text not null check (char_length(body) between 1 and 20),
  is_correct boolean not null default false,
  manual boolean not null default false,
  created_at timestamptz not null default now()
);
create index if not exists game_guesses_round_idx on public.game_guesses (round_id, id desc);

-- 遊戲進度（只有一列）
create table if not exists public.game_state (
  id int primary key default 1 check (id = 1),
  question_id uuid references public.game_questions(id) on delete set null,
  status text not null default 'idle' check (status in ('idle','open','won','revealed')),
  round_id uuid not null default gen_random_uuid(),
  seconds int not null default 90 check (seconds between 0 and 600),
  ends_at timestamptz,
  time_up boolean not null default false,
  winner_guess_id bigint references public.game_guesses(id) on delete set null,
  board boolean not null default false,
  final boolean not null default false,
  strokes jsonb not null default '[]'::jsonb check (jsonb_typeof(strokes) = 'array' and pg_column_size(strokes) <= 800000),
  updated_at timestamptz not null default now()
);
insert into public.game_state (id) values (1) on conflict (id) do nothing;

-- 提示功能（之後加的欄位，用 add column if not exists 才能重複執行）
alter table public.game_questions add column if not exists hint text not null default '';
alter table public.game_state add column if not exists hint_shown boolean not null default false;
-- 自動開始：按「下一題」後 10 秒自動開放搶答
alter table public.game_state add column if not exists auto_start_at timestamptz;
-- 同名玩家：重新加入時用名字找回原本的玩家（不分大小寫、前後空白）
create index if not exists game_players_name_idx on public.game_players (lower(name));
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'game_questions_hint_len') then
    alter table public.game_questions add constraint game_questions_hint_len check (char_length(hint) <= 40);
  end if;
end $$;

-- 每個答案的長度限制
create or replace function public.game_answers_ok(a text[]) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(bool_and(char_length(x) between 1 and 30), true) from unnest(a) x;
$$;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'game_questions_answers_len') then
    alter table public.game_questions add constraint game_questions_answers_len check (public.game_answers_ok(answers));
  end if;
end $$;

-- 題目更新時間
create or replace function public.game_touch() returns trigger
language plpgsql set search_path = '' as $$
begin new.updated_at := now(); return new; end $$;
drop trigger if exists game_questions_touch on public.game_questions;
create trigger game_questions_touch before update on public.game_questions
  for each row execute function public.game_touch();

-- ---------- 小工具 ----------

create or replace function public.game_is_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.game_admins where user_id = auth.uid());
$$;

-- 比對前先整理：全形轉半形、轉小寫、去掉空格和標點
create or replace function public.game_norm(t text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(
    lower(normalize(coalesce(t, ''), NFKC)),
    '[[:space:][:punct:]、。「」『』【】《》〈〉…‧·・～—“”‘’　]', '', 'g');
$$;

-- 一樣，或是包含其中一個答案（答案至少 2 個字）就算對
create or replace function public.game_is_correct(g text, answers text[]) returns boolean
language sql immutable set search_path = '' as $$
  select exists (
    select 1 from unnest(answers) a
    cross join lateral (select public.game_norm(a) na, public.game_norm(g) ng) n
    where n.na <> '' and (n.ng = n.na or (char_length(n.na) >= 2 and strpos(n.ng, n.na) > 0))
  );
$$;

-- 目前這題（還沒選就用第一題）
create or replace function public.game_current_question() returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(
    (select s.question_id from public.game_state s join public.game_questions q on q.id = s.question_id where s.id = 1),
    (select id from public.game_questions order by position, created_at, id limit 1));
$$;

-- ---------- 賓客用的函式 ----------

-- 讀目前狀態（不含答案；有人答對或公布後才給答案）
create or replace function public.game_public_state(p_player uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  s public.game_state; q public.game_questions;
  qid uuid := public.game_current_question();
  idx int := 0; total int; st text; tu boolean; win text; leaders jsonb; my int; hint text; showhint boolean := false;
begin
  select * into s from public.game_state where id = 1;
  select count(*) into total from public.game_questions;
  select * into q from public.game_questions where id = qid;
  if q.id is not null then
    select count(*) + 1 into idx from public.game_questions x
     where (x.position, x.created_at, x.id) < (q.position, q.created_at, q.id);
  end if;
  st := s.status; tu := s.time_up;
  if st = 'open' and s.ends_at is not null and now() >= s.ends_at then st := 'revealed'; tu := true; end if;
  select g.name into win from public.game_guesses g where g.id = s.winner_guess_id;
  -- 提示：新人按「顯示提示」，或倒數剩 30 秒（短於 60 秒的題目改成剩一半時間）自動出現
  -- 沒填提示時，用第一個正確答案（中文）算字數，公布答案有加英文也不會算錯
  if st = 'open' and q.id is not null then
    showhint := s.hint_shown or (s.ends_at is not null and s.seconds > 0
      and s.ends_at - now() <= make_interval(secs => least(30, s.seconds / 2.0)));
    if showhint then
      hint := coalesce(nullif(q.hint, ''),
        repeat('□', char_length(coalesce(q.answers[1], nullif(q.show_answer, ''), ''))) || '（' ||
        char_length(coalesce(q.answers[1], nullif(q.show_answer, ''), '')) || ' 個字）');
    end if;
  end if;
  if s.board then
    select coalesce(jsonb_agg(jsonb_build_object('name', t.name, 'score', t.score) order by t.score desc, t.created_at), '[]'::jsonb)
      into leaders
      from (select name, score, created_at from public.game_players where score > 0
            order by score desc, created_at limit 8) t;
  end if;
  if p_player is not null then select score into my from public.game_players where id = p_player; end if;
  return jsonb_build_object(
    'status', st, 'round', s.round_id, 'index', idx, 'total', total,
    'question', coalesce(q.question, ''), 'ends_at', s.ends_at, 'now', now(), 'seconds', s.seconds,
    'time_up', tu, 'winner', win,
    'answer', case when st in ('won','revealed') then coalesce(nullif(q.show_answer, ''), q.answers[1]) end,
    'board', s.board, 'final', s.final, 'leaders', leaders, 'hint', hint, 'hint_shown', s.hint_shown,
    'auto_start_at', case when st = 'idle' then s.auto_start_at end,
    'my_score', my, 'player_ok', (p_player is null or my is not null));
end $$;

-- 加入遊戲
create or replace function public.game_join(p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare n text := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g')); p public.game_players;
begin
  if char_length(n) < 1 or char_length(n) > 12 then
    return jsonb_build_object('ok', false, 'reason', 'bad_name');
  end if;
  -- 同名的人重新進來（例如手機畫面跳掉、換了瀏覽器），沿用原本的玩家和分數
  select * into p from public.game_players where lower(name) = lower(n) order by created_at limit 1;
  if p.id is not null then
    return jsonb_build_object('ok', true, 'id', p.id, 'secret', p.secret, 'name', p.name, 'rejoined', true);
  end if;
  if (select count(*) from public.game_players) >= 1000 then
    return jsonb_build_object('ok', false, 'reason', 'full');
  end if;
  insert into public.game_players (name) values (n) returning * into p;
  return jsonb_build_object('ok', true, 'id', p.id, 'secret', p.secret, 'name', p.name);
end $$;

-- 改名字（分數跟著人走）
create or replace function public.game_rename(p_id uuid, p_secret uuid, p_name text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare n text := btrim(regexp_replace(coalesce(p_name, ''), '[[:cntrl:]]', '', 'g'));
begin
  if char_length(n) < 1 or char_length(n) > 12 then return jsonb_build_object('ok', false, 'reason', 'bad_name'); end if;
  update public.game_players set name = n where id = p_id and secret = p_secret;
  if not found then return jsonb_build_object('ok', false, 'reason', 'no_player'); end if;
  return jsonb_build_object('ok', true, 'name', n);
end $$;

-- 送出答案
create or replace function public.game_submit(p_id uuid, p_secret uuid, p_text text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  p public.game_players; s public.game_state; q public.game_questions;
  t text := btrim(regexp_replace(coalesce(p_text, ''), '[[:cntrl:]]', '', 'g'));
  ok boolean; gid bigint; first boolean := false;
begin
  select * into p from public.game_players where id = p_id and secret = p_secret;
  if p.id is null then return jsonb_build_object('ok', false, 'reason', 'no_player'); end if;
  if char_length(t) < 1 or char_length(t) > 20 then return jsonb_build_object('ok', false, 'reason', 'bad_text'); end if;
  if p.last_guess_at is not null and now() - p.last_guess_at < interval '1.2 seconds' then
    return jsonb_build_object('ok', false, 'reason', 'too_fast');
  end if;

  select * into s from public.game_state where id = 1 for update;   -- 一次處理一個，避免兩個人同時搶到
  if s.status <> 'open' then return jsonb_build_object('ok', false, 'reason', 'closed'); end if;
  if s.ends_at is not null and now() >= s.ends_at then
    update public.game_state set status = 'revealed', time_up = true, updated_at = now() where id = 1;
    return jsonb_build_object('ok', false, 'reason', 'closed');
  end if;

  select * into q from public.game_questions where id = s.question_id;
  ok := coalesce(public.game_is_correct(t, q.answers), false);
  update public.game_players set last_guess_at = now() where id = p.id;
  insert into public.game_guesses (round_id, question_id, player_id, name, body, is_correct)
    values (s.round_id, s.question_id, p.id, p.name, t, ok) returning id into gid;
  if ok and s.winner_guess_id is null then
    first := true;
    update public.game_state set status = 'won', winner_guess_id = gid, updated_at = now() where id = 1;
    update public.game_players set score = score + 1 where id = p.id;
  end if;
  return jsonb_build_object('ok', true, 'correct', ok, 'first', first);
end $$;

-- ---------- 新人（管理員）用的函式 ----------

create or replace function public.game_require_admin() returns void
language plpgsql stable security definer set search_path = '' as $$
begin
  if not public.game_is_admin() then raise exception '權限不足' using errcode = '42501'; end if;
end $$;

create or replace function public.game_admin_start() returns void
language plpgsql volatile security definer set search_path = '' as $$
declare qid uuid; s public.game_state;
begin
  perform public.game_require_admin();
  select * into s from public.game_state where id = 1 for update;
  if s.status <> 'idle' then return; end if;
  qid := public.game_current_question();
  if qid is null then raise exception '還沒有題目' using errcode = '22023'; end if;
  update public.game_state set
    question_id = qid, status = 'open', round_id = gen_random_uuid(),
    ends_at = case when seconds > 0 then now() + make_interval(secs => seconds) end,
    time_up = false, winner_guess_id = null, board = false, final = false, hint_shown = false, auto_start_at = null, updated_at = now()
  where id = 1;
end $$;

create or replace function public.game_admin_reveal(p_time_up boolean default false) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  update public.game_state set status = 'revealed', time_up = coalesce(p_time_up, false), updated_at = now()
   where id = 1 and status = 'open';
end $$;

create or replace function public.game_admin_next() returns void
language plpgsql volatile security definer set search_path = '' as $$
declare cur public.game_questions; nxt uuid;
begin
  perform public.game_require_admin();
  perform 1 from public.game_state where id = 1 for update;
  select * into cur from public.game_questions where id = public.game_current_question();
  if cur.id is not null then
    select id into nxt from public.game_questions x
     where (x.position, x.created_at, x.id) > (cur.position, cur.created_at, cur.id)
     order by position, created_at, id limit 1;
  end if;
  if nxt is null then
    update public.game_state set board = true, final = true, updated_at = now() where id = 1;
  else
    update public.game_state set question_id = nxt, status = 'idle', ends_at = null, time_up = false,
      winner_guess_id = null, board = false, final = false, hint_shown = false, strokes = '[]'::jsonb,
      auto_start_at = now() + interval '10 seconds',
      round_id = gen_random_uuid(), updated_at = now()
    where id = 1;
  end if;
end $$;

-- 人工判定答對
create or replace function public.game_admin_mark(p_guess bigint) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare s public.game_state; g public.game_guesses;
begin
  perform public.game_require_admin();
  select * into s from public.game_state where id = 1 for update;
  if s.winner_guess_id is not null or s.status not in ('open','revealed') then return; end if;
  select * into g from public.game_guesses where id = p_guess and round_id = s.round_id;
  if g.id is null then return; end if;
  update public.game_guesses set is_correct = true, manual = true where id = g.id;
  update public.game_state set status = 'won', winner_guess_id = g.id, updated_at = now() where id = 1;
  update public.game_players set score = score + 1 where id = g.player_id;
end $$;

create or replace function public.game_admin_cancel_auto() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  update public.game_state set auto_start_at = null, updated_at = now() where id = 1;
end $$;

create or replace function public.game_admin_hint() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  update public.game_state set hint_shown = true, updated_at = now() where id = 1 and status = 'open';
end $$;

create or replace function public.game_admin_board(p_on boolean) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  update public.game_state set board = coalesce(p_on, false),
    final = case when coalesce(p_on, false) then final else false end, updated_at = now() where id = 1;
end $$;

create or replace function public.game_admin_save_strokes(p_strokes jsonb) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  if jsonb_typeof(p_strokes) <> 'array' then raise exception '格式錯誤' using errcode = '22023'; end if;
  update public.game_state set strokes = p_strokes where id = 1;
end $$;

create or replace function public.game_admin_set_seconds(p_seconds int) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  update public.game_state set seconds = greatest(0, least(600, coalesce(p_seconds, 90))), updated_at = now() where id = 1;
end $$;

-- 切換到某一題（題目設定頁用）
create or replace function public.game_admin_goto(p_question uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  if not exists (select 1 from public.game_questions where id = p_question) then return; end if;
  update public.game_state set question_id = p_question, status = 'idle', ends_at = null, time_up = false,
    winner_guess_id = null, board = false, final = false, hint_shown = false, strokes = '[]'::jsonb,
    auto_start_at = null, round_id = gen_random_uuid(), updated_at = now() where id = 1;
end $$;

-- 重設遊戲：清掉所有玩家、答案、分數，回到第一題（題目保留）
create or replace function public.game_admin_reset() returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  perform public.game_require_admin();
  update public.game_state set question_id = null, status = 'idle', ends_at = null, time_up = false,
    winner_guess_id = null, board = false, final = false, hint_shown = false, strokes = '[]'::jsonb,
    auto_start_at = null, round_id = gen_random_uuid(), updated_at = now() where id = 1;
  delete from public.game_guesses where true;
  delete from public.game_players where true;
end $$;

-- ---------- 權限：先全部收回，再逐項開放 ----------

grant usage on schema public to anon, authenticated;

alter table public.game_admins    enable row level security;
alter table public.game_questions enable row level security;
alter table public.game_players   enable row level security;
alter table public.game_guesses   enable row level security;
alter table public.game_state     enable row level security;

revoke all on public.game_admins, public.game_questions, public.game_players, public.game_guesses, public.game_state
  from anon, authenticated;

-- 管理員可以讀遊戲資料、編輯題目；賓客（anon）完全不能直接讀寫資料表
grant select on public.game_questions, public.game_guesses, public.game_state to authenticated;
grant select (id, name, score, created_at) on public.game_players to authenticated;
grant insert (position, question, answers, show_answer, hint) on public.game_questions to authenticated;
grant update (position, question, answers, show_answer, hint) on public.game_questions to authenticated;
grant delete on public.game_questions to authenticated;

drop policy if exists game_questions_admin on public.game_questions;
create policy game_questions_admin on public.game_questions for all to authenticated
  using (public.game_is_admin()) with check (public.game_is_admin());
drop policy if exists game_players_admin on public.game_players;
create policy game_players_admin on public.game_players for select to authenticated using (public.game_is_admin());
drop policy if exists game_guesses_admin on public.game_guesses;
create policy game_guesses_admin on public.game_guesses for select to authenticated using (public.game_is_admin());
drop policy if exists game_state_admin on public.game_state;
create policy game_state_admin on public.game_state for select to authenticated using (public.game_is_admin());

-- 函式權限
revoke execute on function
  public.game_answers_ok(text[]), public.game_touch(), public.game_is_admin(), public.game_norm(text),
  public.game_is_correct(text, text[]), public.game_current_question(), public.game_public_state(uuid),
  public.game_join(text), public.game_rename(uuid, uuid, text), public.game_submit(uuid, uuid, text),
  public.game_require_admin(), public.game_admin_start(), public.game_admin_reveal(boolean), public.game_admin_next(),
  public.game_admin_mark(bigint), public.game_admin_board(boolean), public.game_admin_save_strokes(jsonb),
  public.game_admin_set_seconds(int), public.game_admin_goto(uuid), public.game_admin_reset(), public.game_admin_hint(), public.game_admin_cancel_auto()
  from public, anon, authenticated;

grant execute on function public.game_public_state(uuid), public.game_join(text),
  public.game_rename(uuid, uuid, text), public.game_submit(uuid, uuid, text) to anon, authenticated;
grant execute on function public.game_is_admin(), public.game_answers_ok(text[]),
  public.game_admin_start(), public.game_admin_reveal(boolean), public.game_admin_next(),
  public.game_admin_mark(bigint), public.game_admin_board(boolean), public.game_admin_save_strokes(jsonb),
  public.game_admin_set_seconds(int), public.game_admin_goto(uuid), public.game_admin_reset(), public.game_admin_hint(), public.game_admin_cancel_auto() to authenticated;

-- ---------- 即時畫筆頻道：只有管理員能收、能送 ----------
do $$ begin
  if to_regclass('realtime.messages') is not null then
    execute 'drop policy if exists game_draw_read on realtime.messages';
    execute $p$create policy game_draw_read on realtime.messages for select to authenticated
              using (realtime.topic() = 'game-draw' and public.game_is_admin())$p$;
    execute 'drop policy if exists game_draw_write on realtime.messages';
    execute $p$create policy game_draw_write on realtime.messages for insert to authenticated
              with check (realtime.topic() = 'game-draw' and public.game_is_admin())$p$;
  end if;
end $$;

-- ---------- 合併已經重複的同名玩家（分數加總、答案紀錄併到最早加入的那位） ----------
do $$
declare d record;
begin
  for d in
    select p.id, k.keep_id from public.game_players p
    join (select lower(name) lname, (array_agg(id order by created_at))[1] keep_id
            from public.game_players group by lower(name) having count(*) > 1) k
      on lower(p.name) = k.lname and p.id <> k.keep_id
  loop
    update public.game_players set score = score + (select score from public.game_players where id = d.id) where id = d.keep_id;
    update public.game_guesses set player_id = d.keep_id where player_id = d.id;
    delete from public.game_players where id = d.id;
  end loop;
end $$;

-- ---------- 範例題目（只有在完全沒有題目時才會加） ----------
insert into public.game_questions (position, question, answers, show_answer)
select * from (values
  (1, '新郎新娘第一次約會的地點？', array['淡水老街','淡水'], '淡水老街'),
  (2, '新娘最喜歡吃的食物？', array['小籠包'], '小籠包'),
  (3, '兩人第一次一起出國去哪裡？', array['日本','東京'], '日本東京')
) v(position, question, answers, show_answer)
where not exists (select 1 from public.game_questions);
