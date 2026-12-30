# 🔥 烤串兄弟 × 🧋 有飲 Youin｜5人朋友點餐紀錄系統

專為 **Pete、莊妹、阿龍、大吉、宸恩** 打造的免密碼多人同步點餐系統，同時整合「烤串兄弟」（8 大分類、89 項餐點）與「有飲 Youin」（9 大分類、50 項飲品與單品）。

## ✨ 主要功能
- **免密碼直接選擇身份**：打開網址點選自己的名字（Pete、莊妹、阿龍、大吉、宸恩）即可同時點燒烤與點飲料。
- **單一介面 4 頁籤架構**：頂部直接並列 **🍢 點菜菜單**、**🧋 飲料菜單**、**👥 每人明細**、**🧾 餐點總統整**，不用切換整套系統，在同一畫面就能看完每個人的餐點與飲料。
- **5 人即時同步**：透過 Server-Sent Events（搭配輪詢備援），大家在 LINE 內建瀏覽器同時點餐都能即時同步。
- **完整雙店菜單與客製化**：
  - **點菜菜單（烤串兄弟）**：89 項餐點、價格、滿額好禮進度條、炸物／鹽酥雞調味選項與備註。
  - **飲料菜單（有飲 Youin）**：52 項飲品與單品，完整支援容量（M/L）、茶底、冰量／溫度（自動遵循限冰飲、鮮奶茶最低微冰、溫熱飲僅做中杯、糖冰固定規則）、甜度與複選加料自動計價。
- **每人明細 & 餐點總統整**：
  - 每人明細在同張卡片直接列出該人的烤串與飲料（僅可編輯自己目前選擇的身份，不分帳）。
  - 餐點總統整頂部單列顯示 5 人點餐進度（點餐中／綠底已點好），下方直接並列烤串與飲料兩張合併點單總表與各別黑底總份數／總金額，方便快速核對官網下單。

## 🚀 本機啟動
不需要安裝任何外部套件，直接用 Node.js 啟動即可：

```bash
node server.js
```

啟動後開啟 `http://localhost:3456`（也可透過 `PORT=8080 node server.js` 自訂埠號）。

## 📱 公開成網址貼到 LINE 群組（兩種最快做法）

### 方法一：最快速臨時公開（免註冊帳號，10 秒拿到 HTTPS 網址）
適合今晚馬上揪團點餐，點完關掉電腦即可：

1. 在本機啟動伺服器：
   ```bash
   node server.js
   ```
2. 另開一個終端機，使用 Cloudflare Quick Tunnel（若未安裝可先執行 `brew install cloudflared`）：
   ```bash
   cloudflared tunnel --url http://localhost:3456
   ```
3. 終端機會印出一個 `https://xxxx-xxxx.trycloudflare.com` 網址，直接貼到 LINE 群組，5 個人用手機點開就能同步點餐！

### 方法二：免費永久網址 ＋ 雲端持久化（Render + Upstash Redis）
本專案已內建 `render.yaml`、`Dockerfile` 與零套件 **Upstash Redis REST API** 雲端存檔支援，就算 Render 免費版休眠重啟，大家的點單也 100% 不會遺失！

1. 前往 https://console.upstash.com 免費建立一個 Redis 資料庫（選離台灣最近的地區如 Tokyo / Singapore），複製頁面中的：
   - `UPSTASH_REDIS_REST_URL`
   - `UPSTASH_REDIS_REST_TOKEN`
2. 前往 https://dashboard.render.com → **New +** → **Blueprint**，連結此 GitHub 倉庫，並在環境變數欄位貼上上面兩組 Upstash 資訊即可部署完成！
3. 部署完成後可開啟 `https://你的網址.onrender.com/healthz`，看到 `"storage": "upstash-redis"` 與 `"cloudConnected": true` 即代表雲端持久化已啟用。
