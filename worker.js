
const MODEL = "@cf/zai-org/glm-4.7-flash";

const XAUS =
  "https://xaus.com/api/v1/spot?currency=TWD&unit=oz&compact=1";

const SB_SPOT =
  "https://standardbullion.com/spot-prices.json";

const HISTORY = metal =>
  `https://standardbullion.com/api/v1/market/history?metal=${metal}&range=5y`;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data, null, 2), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store"
    }
  });

// 取得 JSON 資料
async function getJSON(url) {
  const r = await fetch(url, {
    headers: { accept: "application/json" }
  });

  if (!r.ok) {
    throw new Error(`資料來源錯誤 ${r.status}: ${url}`);
  }

  return r.json();
}

// 統一歷史日期格式
function normalizeDate(value) {
  if (value === undefined || value === null) return null;

  let date;

  if (typeof value === "number" || /^\d+$/.test(String(value))) {
    const n = Number(value);
    date = new Date(n < 1e12 ? n * 1000 : n);
  } else {
    date = new Date(value);
  }

  if (!Number.isFinite(date.getTime())) return null;

  return date.toISOString().slice(0, 10);
}

// 整理歷史資料
function normalizeHistory(points) {
  if (!Array.isArray(points)) return [];

  const map = new Map();

  for (const p of points) {
    const date = normalizeDate(
      p.t ?? p.date ?? p.timestamp ?? p.time
    );

    const price = Number(p.price);

    if (!date || !Number.isFinite(price) || price <= 0) {
      continue;
    }

    map.set(date, { date, price });
  }

  return [...map.values()].sort((a, b) =>
    a.date.localeCompare(b.date)
  );
}

// 檢查歷史資料涵蓋期間
function historyCoverage(points) {
  if (!points.length) {
    return {
      count: 0,
      firstDate: null,
      latestDate: null,
      spanDays: 0,
      spanYears: 0,
      sufficient: false
    };
  }

  const first = new Date(points[0].date);
  const last = new Date(points.at(-1).date);

  const spanDays = Math.max(
    0,
    (last - first) / 86400000
  );

  const spanYears = spanDays / 365.2425;

  return {
    count: points.length,
    firstDate: points[0].date,
    latestDate: points.at(-1).date,
    spanDays: Math.round(spanDays),
    spanYears: Number(spanYears.toFixed(2)),
    sufficient: points.length >= 200 && spanYears >= 4.5
  };
}

// 歷史價格統計
function stats(points) {
  const values = points.map(p => p.price);
  const coverage = historyCoverage(points);

  if (values.length < 30) {
    return {
      ...coverage,
      sufficient: false
    };
  }

  const sorted = [...values].sort((a, b) => a - b);

  const avg = n => {
    const a = values.slice(-n);
    return a.reduce((s, v) => s + v, 0) / a.length;
  };

  const pct = n => {
    if (values.length <= n) return null;

    return (
      (values.at(-1) / values[values.length - 1 - n] - 1) *
      100
    );
  };

  const quantile = p =>
    sorted[Math.floor((sorted.length - 1) * p)];

  const latest = values.at(-1);

  return {
    ...coverage,
    sufficient: coverage.sufficient,

    latest,
    latestDate: points.at(-1).date,

    ma20: values.length >= 20 ? avg(20) : null,
    ma50: values.length >= 50 ? avg(50) : null,
    ma200: values.length >= 200 ? avg(200) : null,

    return20d: pct(20),
    return60d: pct(60),
    return200d: pct(200),

    low5y: sorted[0],
    high5y: sorted.at(-1),

    percentile5y:
      coverage.sufficient
        ? sorted.filter(v => v <= latest).length /
          sorted.length * 100
        : null,

    q25: quantile(0.25),
    median: quantile(0.5),
    q75: quantile(0.75)
  };
}

// 依照日期配對計算歷史金銀比
function historicalRatio(gold, silver) {
  const sMap = new Map(
    silver.map(p => [p.date, p.price])
  );

  return gold
    .map(p => {
      const s = sMap.get(p.date);

      if (!(p.price > 0 && s > 0)) return null;

      return {
        date: p.date,
        ratio: p.price / s
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// 計算金銀比統計
function ratioStats(ratios, current) {
  const values = ratios.map(p => p.ratio);

  const coverage = historyCoverage(
    ratios.map(p => ({
      date: p.date,
      price: p.ratio
    }))
  );

  const sorted = [...values].sort((a, b) => a - b);

  const enough =
    coverage.sufficient &&
    values.length >= 200;

  return {
    ...coverage,

    current,

    historicalCount: values.length,

    percentile5y: enough
      ? sorted.filter(v => v <= current).length /
        sorted.length * 100
      : null,

    low5y: sorted.length ? sorted[0] : null,

    median5y: sorted.length
      ? sorted[Math.floor(sorted.length / 2)]
      : null,

    high5y: sorted.length ? sorted.at(-1) : null,

    latestHistoryDate: ratios.at(-1)?.date || null,

    historicalLatest: ratios.at(-1)?.ratio || null,

    sufficient: enough
  };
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
    throw new Error("XAUS 即時金銀價格資料不完整");
  }

  const fx = Number(spot.fx_rate);
  const twdGold = Number(spot.xau?.price);

  const gp = normalizeHistory(goldHistory.points);
  const sp = normalizeHistory(silverHistory.points);

  const ratios = historicalRatio(gp, sp);
  const ratio = gold / silver;

  const goldCoverage = historyCoverage(gp);
  const silverCoverage = historyCoverage(sp);

  const rStats = ratioStats(ratios, ratio);

  return {
    time: new Date().toISOString(),

    source: "XAUS + Standard Bullion",

    xauUsd: gold,
    xagUsd: silver,
    ratio,

    usdTwd: fx > 0 ? fx : null,

    xauTwdPerOz:
      twdGold > 0 ? twdGold : null,

    goldStats: stats(gp),
    silverStats: stats(sp),

    ratioHistory: rStats,

    historyQuality: {
      gold: goldCoverage,
      silver: silverCoverage,

      ratio: {
        count: ratios.length,
        firstDate: ratios[0]?.date || null,
        latestDate: ratios.at(-1)?.date || null,
        sufficient: rStats.sufficient
      }
    },

    dataFreshness: {
      xausUpdated: spot.updated_at || null,
      xausState: spot.data_state?.status || null,

      standardBullionUpdated:
        sb.updated || null,

      standardBullionAttribution:
        sb.attribution || null
    }
  };
}

// AI 市場分析
async function analyze(env, market) {
  if (!env.AI) {
    throw new Error("Cloudflare AI binding 不存在");
  }

  const quality = market.historyQuality;
  const qualityWarning = [];

  if (!quality.gold.sufficient) {
    qualityWarning.push("黃金五年歷史資料涵蓋不足");
  }

  if (!quality.silver.sufficient) {
    qualityWarning.push("白銀五年歷史資料涵蓋不足");
  }

  if (!quality.ratio.sufficient) {
    qualityWarning.push("金銀比五年歷史配對資料不足");
  }

  const prompt = `
你是一位嚴謹、保守的貴金屬市場分析研究員。

請使用繁體中文分析黃金與白銀。

【重要規則】
1. 不可捏造價格、經濟數據或歷史分位。
2. 不可把缺失資料當成正常資料。
3. 歷史資料不足時，必須降低信心程度。
4. 不可混淆即時報價與歷史收盤價。
5. 金銀比必須結合歷史分位及價格趨勢判斷。
6. 不可只靠固定金銀比門檻決定買進。
7. 不可保證獲利。

【使用者策略】
黃金作為長期保值底倉，
白銀作為主要獲利部位。

【資料品質警告】
${qualityWarning.length
  ? qualityWarning.join("\n")
  : "目前歷史資料通過基本涵蓋期間檢查。"}

【分析問題】
1. 黃金目前適合分批買進、等待或觀望？
2. 白銀目前適合分批買進、等待或觀望？
3. 金銀比目前的歷史位置及方向代表什麼？
4. 白銀是否出現相對黃金的補漲條件？
5. 美元兌台幣對台灣買家有何影響？
6. 下一步應等待哪些買進條件？
7. 整體風險及信心程度。

【買進結論只能使用以下三種】
- 可分批布局
- 等待回檔或確認
- 觀望，避免追高

【特別要求】
若金銀比歷史分位為 null，
不得自行估計五年歷史分位。

若歷史資料不足，
必須明確指出缺少哪些資料，
並將結論保守化。

請區分事實、推論與不確定性。

請分別提供黃金與白銀的結論，
並提供以下格式：

一、今日市場摘要
二、黃金分析與買進結論
三、白銀分析與買進結論
四、金銀比分析
五、白銀相對補漲觀察
六、台幣匯率影響
七、下一步觀察條件
八、整體風險與信心程度

請簡潔、具體，避免重複市場資料。

【市場資料】
${JSON.stringify(market)}
`;

  let result;

  try {
    result = await env.AI.run(MODEL, {
      messages: [
        {
          role: "system",
          content:
            "你是嚴謹、保守、重視數據品質的貴金屬市場分析師。請使用繁體中文回答。"
        },
        {
          role: "user",
          content: prompt
        }
      ],

      max_completion_tokens: 3000,
      temperature: 0.2,

      chat_template_kwargs: {
        enable_thinking: false
      }
    });

  } catch (error) {
    throw new Error(
      `Cloudflare AI 呼叫失敗：${error.message || error}`
    );
  }

  // 只讀取正式回答，不讀取 reasoning
  let response =
    result?.choices?.[0]?.message?.content ??
    result?.response ??
    result?.result ??
    null;

  // 相容文字區塊陣列
  if (Array.isArray(response)) {
    response = response
      .map(item => {
        if (typeof item === "string") return item;
        return item?.text || item?.content || "";
      })
      .filter(Boolean)
      .join("\n");
  }

  if (typeof response !== "string") {
    response = "";
  }

  response = response.trim();

  // AI 沒有產生正式回答時回報診斷資訊
  if (!response) {
    const choice = result?.choices?.[0];

    throw new Error(
      "AI 沒有產生正式回答。" +
      ` finish_reason=${choice?.finish_reason || "unknown"}` +
      `，usage=${JSON.stringify(result?.usage || {})}` +
      `，model=${result?.model || MODEL}`
    );
  }

  // 防止將遭截斷的報告當成成功
  if (result?.choices?.[0]?.finish_reason === "length") {
    throw new Error(
      "AI 回答達到輸出上限，報告可能不完整。"
    );
  }

  return response;
}

// LINE 推播
async function pushLine(env, message) {
  const userId =
    await env.SETTINGS.get("LINE_USER_ID");

  if (!userId) {
    throw new Error(
      "尚未取得 LINE 使用者 ID，請先加入官方帳號並傳送訊息"
    );
  }

  if (!env.LINE_CHANNEL_ACCESS_TOKEN) {
    throw new Error("缺少 LINE_CHANNEL_ACCESS_TOKEN");
  }

  const r = await fetch(
    "https://api.line.me/v2/bot/message/push",
    {
      method: "POST",

      headers: {
        Authorization:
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
  let stage = "初始化";

  try {
    stage = "取得市場資料";
    const market = await getMarketData();

    stage = "AI 市場分析";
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

    stage = "儲存 AI 報告";

    await env.SETTINGS.put("LAST_REPORT", message);

    await env.SETTINGS.put(
      "LAST_MARKET",
      JSON.stringify(market)
    );

    await env.SETTINGS.put(
      "LAST_REPORT_TIME",
      new Date().toISOString()
    );

    // LINE 推播失敗不影響 AI 報告保存
    stage = "LINE 推播";

    try {
      await pushLine(env, message);

      await env.SETTINGS.put(
        "LAST_REPORT_STATUS",
        JSON.stringify({
          success: true,
          linePush: true,
          time: new Date().toISOString()
        })
      );

      return {
        success: true,
        linePush: true,
        market,
        report
      };

    } catch (lineError) {
      const lineMessage =
        lineError.message || String(lineError);

      await env.SETTINGS.put(
        "LAST_REPORT_STATUS",
        JSON.stringify({
          success: true,
          linePush: false,
          lineError: lineMessage,
          time: new Date().toISOString()
        })
      );

      return {
        success: true,
        linePush: false,
        lineError: lineMessage,
        market,
        report
      };
    }

  } catch (error) {
    const message =
      `每日分析失敗（${stage}）：${error.message || error}`;

    await env.SETTINGS.put(
      "LAST_REPORT_ERROR",
      JSON.stringify({
        stage,
        error: error.message || String(error),
        time: new Date().toISOString()
      })
    );

    throw new Error(message);
  }
}

// LINE 簽章驗證
async function verifyLine(request, body, secret) {
  const signature =
    request.headers.get("x-line-signature");

  if (!signature || !secret) return false;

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

// LINE Webhook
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

// Worker 主程式：ES Module 格式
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

      // 行情測試
      if (url.pathname === "/api/market") {
        const market = await getMarketData();

        return json({
          success: true,
          market
        });
      }

      // 最新報告讀取
      if (url.pathname === "/api/report") {
        const report =
          await env.SETTINGS.get("LAST_REPORT");

        const status =
          await env.SETTINGS.get("LAST_REPORT_STATUS");

        const error =
          await env.SETTINGS.get("LAST_REPORT_ERROR");

        return json({
          success: true,
          report: report || null,
          status: status ? JSON.parse(status) : null,
          lastError: error ? JSON.parse(error) : null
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

      // 靜態網站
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

  async scheduled(controller, env, ctx) {
    const task =
      controller.cron === "0 0 * * *"
        ? "每日 AI 分析"
        : "每小時行情監控";

    ctx.waitUntil(
      (async () => {
        try {
          if (controller.cron === "0 0 * * *") {
            await dailyReport(env);
          } else {
            await hourlyCheck(env);
          }

          await env.SETTINGS.put(
            "SCHEDULED_LAST_ERROR",
            JSON.stringify({
              success: true,
              task,
              time: new Date().toISOString()
            })
          );

        } catch (error) {
          await env.SETTINGS.put(
            "SCHEDULED_LAST_ERROR",
            JSON.stringify({
              success: false,
              task,
              error: error.message || String(error),
              time: new Date().toISOString()
            })
          );
        }
      })()
    );
  }
};
