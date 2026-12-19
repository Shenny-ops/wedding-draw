-- =========================================================
-- 婚禮你畫我猜：設定管理員（第 2 步）
-- 先在 Authentication → Users → Add user 建好帳號，
-- 再把下面的 Email 換成那個帳號，整份貼上按 Run
-- =========================================================
insert into public.game_admins (user_id)
select id from auth.users where email = 'your-email@example.com'
on conflict (user_id) do nothing;

-- 確認：下面應該會列出你的 Email
select u.email from public.game_admins a join auth.users u on u.id = a.user_id;
