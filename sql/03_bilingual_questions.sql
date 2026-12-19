-- =========================================================
-- 婚禮你畫我猜：題目加上英文（跑一次就好，重複跑也沒關係）
-- 1. 修正：沒填提示時，用中文答案算字數（公布答案加了英文也不會算錯）
-- 2. 11 題的題目、可接受的答案、公布答案都加上英文
--    （用每題原本的中文答案找到那一題，所以題目順序不影響）
-- =========================================================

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
    'my_score', my, 'player_ok', (p_player is null or my is not null));
end $$;

update public.game_questions set
  question = '哲鳴&心萱第一次約會的地點？ / Where did Jimmy & Shenny go on their first date?',
  answers = array['丹堤咖啡', '咖啡廳', 'Dante Coffee', 'Dante', 'coffee shop', 'cafe', 'café'],
  show_answer = '丹堤咖啡 Dante Coffee'
where '丹堤咖啡' = any(answers);

update public.game_questions set
  question = '心萱最喜歡吃的食物？ / What is Shenny''s favorite food?',
  answers = array['甕窯雞', '甕仔雞', 'jar chicken', 'jar roasted chicken', 'clay pot chicken', 'kiln chicken'],
  show_answer = '甕窯雞 Jar-Roasted Chicken'
where '甕窯雞' = any(answers);

update public.game_questions set
  question = '哲鳴&心萱蜜月要去哪裡？ / Where are Jimmy & Shenny going for their honeymoon?',
  answers = array['沖繩', 'Okinawa'],
  show_answer = '沖繩 Okinawa'
where '沖繩' = any(answers);

update public.game_questions set
  question = '兩人第一次在哪裡見面？ / Where did they first meet?',
  answers = array['排球場', 'volleyball'],
  show_answer = '排球場 Volleyball Court'
where '排球場' = any(answers);

update public.game_questions set
  question = '哲鳴的拿手菜是什麼？ / What is Jimmy''s signature dish?',
  answers = array['高麗菜', 'cabbage'],
  show_answer = '高麗菜 Cabbage'
where '高麗菜' = any(answers);

update public.game_questions set
  question = '請猜猜以下手語是什麼意思 / Guess what this sign language means',
  answers = array['結婚', 'marry', 'married', 'marriage', 'wedding'],
  show_answer = '結婚 Get Married'
where '結婚' = any(answers);

update public.game_questions set
  question = '兩人約會最常吃的食物？ / What do they eat most often on dates?',
  answers = array['湯包', 'soup dumpling', 'xiaolongbao', 'xiao long bao'],
  show_answer = '南屯橋鮮肉湯包 Soup Dumplings'
where '湯包' = any(answers);

update public.game_questions set
  question = '哲鳴小時候的夢想職業？ / What did Jimmy want to be as a kid?',
  answers = array['小丑', 'clown'],
  show_answer = '小丑 Clown'
where '小丑' = any(answers);

update public.game_questions set
  question = '心萱小時候的夢想職業？ / What did Shenny want to be as a kid?',
  answers = array['畫家', '設計師', 'painter', 'artist', 'designer'],
  show_answer = '畫家、設計師 Painter / Designer'
where '畫家' = any(answers);

update public.game_questions set
  question = '哲鳴不喜歡的食物/飲品 / What food or drink does Jimmy dislike?',
  answers = array['冰滴咖啡', 'cold brew', 'cold drip', 'iced drip coffee', 'dutch coffee'],
  show_answer = '冰滴咖啡 Cold Drip Coffee'
where '冰滴咖啡' = any(answers);

update public.game_questions set
  question = '哲鳴跟心萱求婚的地點？ / Where did Jimmy propose to Shenny?',
  answers = array['心萱家', 'Shenny''s house', 'Shenny''s home', 'her house', 'her home', 'bride''s house', 'bride''s home'],
  show_answer = '心萱家 Shenny''s Home'
where '心萱家' = any(answers);

-- 確認：下面會列出 11 題更新後的內容
select position, question, array_to_string(answers, '、') as answers, show_answer
from public.game_questions order by position, created_at;
