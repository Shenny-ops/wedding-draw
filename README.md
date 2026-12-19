# 婚禮你畫我猜

新人在平板上畫畫，投影幕即時顯示，賓客用手機搶答。Supabase + GitHub Pages。

| 頁面 | 網址 | 誰用 |
|---|---|---|
| 賓客搶答 | `/`（QR Code 指到這裡） | 賓客手機 |
| 新人平板 | `/tablet.html` | 新人（要登入） |
| 投影幕 | `/screen.html` | 接投影機的電腦（要登入） |
| 題目設定 | `/setup.html` | 新人（要登入） |

## 設定
1. Supabase SQL Editor 執行 `sql/01_game.sql`
2. Authentication → Users → Add user（勾 Auto Confirm），再執行 `sql/02_admin.sql`（換成你的 Email）
3. `config.js` 填 Project URL 和 Publishable key

## 架構
- 畫筆：平板 → 投影幕走 Supabase Realtime 私人頻道（每 0.1 秒打包一次）
- 賓客：不連即時頻道，每 2～3 秒向資料庫問一次狀態
- 投影幕、平板：每 1 秒更新一次答案和狀態

安全說明見 `docs/SECURITY.md`。
