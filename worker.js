
const MODEL = "@cf/zai-org/glm-4.7-flash";

const XAUS =
  "https://xaus.com/api/v1/spot?currency=TWD&unit=oz&compact=1";

const SB_SPOT =
  "https://standardbullion.com/spot-prices.json";

const HISTORY = (metal) =>
  `https://standardbullion.com/api/v1/market/history?metal=${metal}&range=5y`;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });

async function getJSON(url) {
  const r = await fetch(url, {
    headers: {
      "accept": "application/json"
    }
  });

  if (!r.ok) {
    throw new Error(`資料來源錯誤 ${r.status}: ${url}`);
  }

  return r.json();
}

// 歷史價格統計
function stats(points) {
  const values = (Array.isArray(points) ? points : [])
    .map(p => Number(p.price))
    .filter(n => Number.isFinite(n) && n > 0);

  if (values.length < 30) {
    return {
      count: values.length,
      sufficient: false
    };
  }

  const sorted = [...values].sort((a, b) => a - b);

  const avg = n => {
    const a = values.slice(-n);
    return a.reduce((s, v) => s + v, 0) / a.length;
  };

  const pct = n => {
    const i = Math.max(0, values.length - 1 - n);
    return (values.at(-1) / values[i] - 1) * 100;
  };

  const quantile = p =>
    sorted[Math.floor((sorted.length - 1) * p)];

  return {
    count: values.length,
    sufficient: values.length >= 200,
    latest: values.at(-1),
    ma20: avg(20),
    ma50: avg(50),
    ma200: values.length >= 200 ? avg(200) : null,
    return20d: pct(20),
    return60d: pct(60),
    return200d: pct(200),
    low5y: sorted[0],
    high5y: sorted.at(-1),

    percentile5y:
      values.length >= 200
        ? sorted.filter(v => v <= values.at(-1)).length /
          sorted.length * 100
        : null,

    q25: quantile(0.25),
    median: quantile(0.5),
    q75: quantile(0.75)
  };
}

// 計算歷史金銀比
function historicalRatio(gold, silver) {
  const sMap = new Map(
    silver.map(p => [
      String(p.t).slice(0, 10),
      Number(p.price)
    ])
  );

  return gold
    .map(p => {
      const date = String(p.t).slice(0, 10);
      const g = Number(p.price);
      const s = sMap.get(date);

      return g > 0 && s > 0
        ? { date, ratio: g / s }
        : null;
    })
    .filter(Boolean);
}

// 取得完整市場資料
async function getMarketData() {
  const [
    spot,
    sb,
    goldHistory,
    silverHistory
  ] = await Promise.all([
    getJSON(XAUS),
    getJSON(SB_SPOT),
    getJSON(HISTORY("XAU")),
    getJSON(HISTORY("XAG"))
  ]);

  const gold = Number(spot.spot_usd_oz);
  const silver = Number(spot.silver_usd_oz);

  if (!(gold > 0 && silver > 0)) {
    throw new Error(
      "即時金銀價格資料不完整，請檢查 XAUS API 回傳格式"
    );
  }

  const ratio = gold / silver;

  const fx = Number(spot.fx_rate);
  const twdGold = Number(spot.xau?.price);

  const gp = Array.isArray(goldHistory.points)
    ? goldHistory.points
    : [];

  const sp = Array.isArray(silverHistory.points)
    ? silverHistory.points
    : [];

  const ratios = historicalRatio(gp, sp);

  const ratioValues = ratios
    .map(p => p.ratio)
    .sort((a, b) => a - b);

  const ratioPercentile = ratioValues.length >= 200
    ? ratioValues.filter(v => v <= ratio).length /
      ratioValues.length * 100
    : null;

  return {
    time: new Date().toISOString(),

    source: "XAUS + Standard Bullion",

    xauUsd: gold,
    xagUsd: silver,
    ratio,

    usdTwd: fx > 0 ? fx : null,
    xauTwdPerOz: twdGold > 0 ? twdGold : null,

    goldStats: stats(gp),
    silverStats: stats(sp),

    ratioHistory: {
      count: ratios.length,
      sufficient: ratios.length >= 200,
      current: ratio,
      percentile5y: ratioPercentile,

      low5y: ratioValues.length
        ? ratioValues[0]
        : null,

      median5y: ratioValues.length
        ? ratioValues[Math.floor(ratioValues.length / 2)]
        : null,

      high5y: ratioValues.length
        ? ratioValues.at(-1)
        : null,

      latestHistoryDate:
        ratios.at(-1)?.date || null
    },

    dataFreshness: {
      xausUpdated: spot.updated_at || null,
      xausState: spot.data_state?.status || null,
      standardBullionUpdated: sb.updated || null,
      standardBullionAttribution:
        sb.attribution || null
    }
  };
}

// AI 市場分析
async function analyze(env, market) {
  const prompt = `
你是一位謹慎的貴金屬市場分析研究員。

請使用繁體中文，根據下列真實市場數據分析黃金與白銀。

不可捏造數據、不可假裝有未提供的經濟數據。

若歷史資料不足、資料來源過舊或來源不一致，
必須明確說明。

金銀比必須結合五年歷史分位、趨勢與金銀各自技術狀態判斷，
不可使用固定金銀比門檻直接下買進結論。

使用者的策略：
黃金作為長期保值底倉，白銀作為主要獲利部位。

分析應重視分批買入、風險控制與避免追高。

請回答：

1. 黃金目前適合分批買進、等待或觀望？理由？
2. 白銀目前適合分批買進、等待或觀望？理由？
3. 金銀比的歷史位置與方向代表什麼？
4. 目前是否有白銀相對黃金的補漲條件？
5. 台幣匯率對台灣買家的影響？
6. 下一步應等待哪些條件？
7. 整體風險及信心程度。

每種金屬只能使用以下三種結論：

「可分批布局」
「等待回檔或確認」
「觀望，避免追高」

請區分事實、推論與不確定性。

不要保證獲利，不要給出虛構的目標價。

市場資料：
${JSON.stringify(market)}
`;

  const result = await env.AI.run(MODEL, {
    messages: [
      {
        role: "system",
        content:
          "你是嚴謹、保守、重視數據品質的貴金屬市場分析師。"
      },
      {
        role: "user",
        content: prompt
      }
    ],
    max_tokens: 1800,
    temperature: 0.2
  });

  return result.response ||
    result.result ||
    JSON.stringify(result);
}

// LINE 推播
async function pushLine(env, message) {
  const userId = await env.SETTINGS.get("LINE_USER_ID");

  if (!userId) {
    throw new Error(
      "尚未取得 LINE 使用者 ID，請先加入官方帳號並傳送訊息"
    );
  }

  const r = await fetch(
    "https://api.line.me/v2/bot/message/push",
    {
      method: "POST",

      headers: {
        "Authorization":
          `Bearer ${env.LINE_CHANNEL_ACCESS_TOKEN}`,
        "Content-Type": "application/json"
      },

      body: JSON.stringify({
        to: userId,
        messages: [{
          type: "text",
          text: message.slice(0, 4900)
        }]
      })
    }
  );

  if (!r.ok) {
    throw new Error(
      `LINE 推播失敗：${r.status} ${await r.text()}`
    );
  }
}

// 每日 AI 報告
async function dailyReport(env) {
  const market = await getMarketData();

  const report = await analyze(env, market);

  const message =
    `【AI 金銀市場每日分析】\n` +
    `資料時間：${market.time}\n\n` +
    `黃金 XAU/USD：${market.xauUsd}\n` +
    `白銀 XAG/USD：${market.xagUsd}\n` +
    `金銀比：${market.ratio.toFixed(2)}\n` +
    `USD/TWD：${market.usdTwd ?? "資料不足"}\n\n` +
    `${report}\n\n` +
    `資料來源：XAUS、Standard Bullion`;

  await env.SETTINGS.put("LAST_REPORT", message);

  await env.SETTINGS.put(
    "LAST_MARKET",
    JSON.stringify(market)
  );

  await pushLine(env, message);

  return {
    success: true,
    market,
    report
  };
}

// LINE Webhook 簽章驗證
async function verifyLine(request, body, secret) {
  const signature =
    request.headers.get("x-line-signature");

  if (!signature || !secret) {
    return false;
  }

  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    {
      name: "HMAC",
      hash: "SHA-256"
    },
    false,
    ["sign"]
  );

  const digest = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body)
  );

  const expected = btoa(
    String.fromCharCode(...new Uint8Array(digest))
  );

  return signature === expected;
}

// LINE Webhook 接收
async function webhook(request, env) {
  const body = await request.text();

  if (!(await verifyLine(
    request,
    body,
    env.LINE_CHANNEL_SECRET
  ))) {
    return new Response(
      "Invalid signature",
      { status: 401 }
    );
  }

  const data = JSON.parse(body);

  for (const event of data.events || []) {
    const userId = event.source?.userId;

    if (
      userId &&
      ["follow", "message"].includes(event.type)
    ) {
      await env.SETTINGS.put(
        "LINE_USER_ID",
        userId
      );
    }
  }

  return new Response("OK");
}

// 每小時行情監控
async function hourlyCheck(env) {
  const market = await getMarketData();

  const previousRaw =
    await env.SETTINGS.get("LAST_HOURLY_MARKET");

  await env.SETTINGS.put(
    "LAST_HOURLY_MARKET",
    JSON.stringify(market)
  );

  if (!previousRaw) return;

  const previous = JSON.parse(previousRaw);

  if (
    !(previous.xauUsd > 0) ||
    !(previous.xagUsd > 0) ||
    !(previous.ratio > 0)
  ) {
    return;
  }

  const goldMove = Math.abs(
    (market.xauUsd / previous.xauUsd - 1) * 100
  );

  const silverMove = Math.abs(
    (market.xagUsd / previous.xagUsd - 1) * 100
  );

  const ratioMove = Math.abs(
    (market.ratio / previous.ratio - 1) * 100
  );

  if (
    goldMove >= 1 ||
    silverMove >= 1.5 ||
    ratioMove >= 1.5
  ) {
    const report = await analyze(env, market);

    await pushLine(
      env,

      `【金銀市場重大變化提醒】\n` +
      `黃金一小時變動：${goldMove.toFixed(2)}%\n` +
      `白銀一小時變動：${silverMove.toFixed(2)}%\n` +
      `金銀比變動：${ratioMove.toFixed(2)}%\n\n` +
      report
    );
  }
}

// Cloudflare Worker 主程式
export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    try {
      // LINE Webhook
      if (
        url.pathname === "/webhook" &&
        request.method === "POST"
      ) {
        return await webhook(request, env);
      }

      // 健康檢查
      if (url.pathname === "/api/health") {
        return json({
          status: "ok",
          ai: Boolean(env.AI),
          kv: Boolean(env.SETTINGS),
          assets: Boolean(env.ASSETS)
        });
      }

      // 行情資料測試，不呼叫 AI、不推播 LINE
      if (url.pathname === "/api/market") {
        const market = await getMarketData();

        return json({
          success: true,
          market
        });
      }

      // 管理員手動執行 AI 分析
      if (url.pathname === "/api/analyze") {
        if (
          !env.ADMIN_SECRET ||
          request.headers.get("Authorization") !==
            `Bearer ${env.ADMIN_SECRET}`
        ) {
          return json({
            error: "Unauthorized"
          }, 401);
        }

        const result = await dailyReport(env);

        return json(result);
      }

      // 網站靜態檔案
      if (env.ASSETS) {
        return env.ASSETS.fetch(request);
      }

      return new Response(
        "Not found",
        { status: 404 }
      );

    } catch (error) {
      return json({
        success: false,
        error: error.message || "Unknown error"
      }, 500);
    }
  },

  // 定時任務
  async scheduled(controller, env, ctx) {
    if (controller.cron === "0 0 * * *") {
      ctx.waitUntil(dailyReport(env));
    } else {
      ctx.waitUntil(hourlyCheck(env));
    }
  }
};
