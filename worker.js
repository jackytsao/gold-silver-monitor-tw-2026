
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

// ---------- 基礎工具 ----------

async function getJSON(url) {
  const r = await fetch(url, {
    headers: { accept: "application/json" }
  });

  if (!r.ok) {
    throw new Error(`資料來源錯誤 ${r.status}: ${url}`);
  }

  return r.json();
}

function normalizeDate(value) {
  if (value === undefined || value === null) return null;

  let date;

  if (
    typeof value === "number" ||
    /^\d+$/.test(String(value))
  ) {
    const n = Number(value);
    date = new Date(n < 1e12 ? n * 1000 : n);
  } else {
    date = new Date(value);
  }

  if (!Number.isFinite(date.getTime())) return null;

  return date.toISOString().slice(0, 10);
}

function normalizeHistory(points) {
  if (!Array.isArray(points)) return [];

  const map = new Map();

  for (const p of points) {
    const date = normalizeDate(
      p.t ?? p.date ?? p.timestamp ?? p.time
    );

    const price = Number(
      p.price ?? p.close ?? p.value ?? p.y
    );

    if (
      !date ||
      !Number.isFinite(price) ||
      price <= 0
    ) {
      continue;
    }

    map.set(date, { date, price });
  }

  return [...map.values()].sort((a, b) =>
    a.date.localeCompare(b.date)
  );
}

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
    sufficient:
      points.length >= 200 &&
      spanYears >= 4.5
  };
}

function average(values) {
  if (!values.length) return null;

  return values.reduce((a, b) => a + b, 0) /
    values.length;
}

function median(values) {
  if (!values.length) return null;

  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);

  return sorted.length % 2
    ? sorted[middle]
    : (sorted[middle - 1] + sorted[middle]) / 2;
}

function percentileRank(values, current) {
  if (!values.length || !Number.isFinite(current)) {
    return null;
  }

  const count = values.filter(v => v <= current).length;

  return Number(
    (count / values.length * 100).toFixed(2)
  );
}

// ---------- 歷史統計 ----------

function stats(points, currentPrice) {
  const values = points.map(p => p.price);
  const coverage = historyCoverage(points);

  if (values.length < 30) {
    return {
      ...coverage,
      sufficient: false,
      latestPrice: currentPrice,
      error: "歷史資料筆數不足"
    };
  }

  const sorted = [...values].sort((a, b) => a - b);

  const avg = n =>
    values.length >= n
      ? average(values.slice(-n))
      : null;

  const returnPct = n => {
    if (values.length <= n) return null;

    const base = values[values.length - 1 - n];

    return Number(
      ((values.at(-1) / base - 1) * 100).toFixed(2)
    );
  };

  const high = sorted.at(-1);
  const low = sorted[0];

  const ma20 = avg(20);
  const ma50 = avg(50);
  const ma200 = avg(200);

  const drawdownFromHigh =
    high > 0
      ? Number(((currentPrice / high - 1) * 100).toFixed(2))
      : null;

  const percentile = coverage.sufficient
    ? percentileRank(values, currentPrice)
    : null;

  return {
    ...coverage,

    sufficient: coverage.sufficient,

    latestHistoricalClose: values.at(-1),
    latestHistoricalDate: points.at(-1).date,

    currentPrice,

    ma20,
    ma50,
    ma200,

    return20d: returnPct(20),
    return60d: returnPct(60),
    return200d: returnPct(200),

    low,
    high,

    median: median(values),

    q25: sorted[Math.floor((sorted.length - 1) * 0.25)],
    q75: sorted[Math.floor((sorted.length - 1) * 0.75)],

    percentile5y: percentile,

    drawdownFromHigh,

    aboveMA20:
      ma20 === null ? null : currentPrice > ma20,

    aboveMA50:
      ma50 === null ? null : currentPrice > ma50,

    aboveMA200:
      ma200 === null ? null : currentPrice > ma200
  };
}

// ---------- 金銀比歷史配對 ----------

function historicalRatio(gold, silver) {
  const silverMap = new Map(
    silver.map(p => [p.date, p.price])
  );

  return gold
    .map(p => {
      const s = silverMap.get(p.date);

      if (!(p.price > 0 && s > 0)) return null;

      return {
        date: p.date,
        ratio: p.price / s
      };
    })
    .filter(Boolean)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function ratioStats(ratios, current) {
  const values = ratios.map(p => p.ratio);

  const coverage = historyCoverage(
    ratios.map(p => ({
      date: p.date,
      price: p.ratio
    }))
  );

  const enoughForFiveYears =
    coverage.sufficient &&
    values.length >= 200;

  const returnPct = n => {
    if (values.length <= n) return null;

    return Number(
      ((values.at(-1) / values[values.length - 1 - n] - 1) * 100)
        .toFixed(2)
    );
  };

  return {
    count: values.length,

    firstDate: coverage.firstDate,
    latestDate: coverage.latestDate,

    spanDays: coverage.spanDays,
    spanYears: coverage.spanYears,

    sufficient: enoughForFiveYears,

    current,

    // 樣本統計，資料不足時絕不稱為五年統計
    sampleLow: values.length ? Math.min(...values) : null,
    sampleHigh: values.length ? Math.max(...values) : null,
    sampleMedian: median(values),

    samplePercentile:
      values.length >= 30
        ? percentileRank(values, current)
        : null,

    fiveYearPercentile:
      enoughForFiveYears
        ? percentileRank(values, current)
        : null,

    return20d: returnPct(20),
    return60d: returnPct(60),

    sampleDescription: enoughForFiveYears
      ? "歷史資料符合五年統計基本條件"
      : `目前僅有 ${coverage.spanYears} 年配對資料，不足以代表五年`
  };
}

// ---------- 買進評分 ----------

// 評分組成：
// 歷史估值 35 分
// 距離歷史高點 25 分
// 短中期動能 25 分
// 中長期趨勢 15 分

function scoreMetal(name, marketStats) {
  const s = marketStats;

  if (
    !s ||
    !s.sufficient ||
    !Number.isFinite(s.currentPrice) ||
    !Number.isFinite(s.percentile5y)
  ) {
    return {
      metal: name,
      score: null,
      action: "資料不足，暫不評分",
      confidence: "低",
      reason: "歷史資料未達五年統計基本條件"
    };
  }

  let valueScore = 0;
  const p = s.percentile5y;

  if (p <= 20) valueScore = 35;
  else if (p <= 35) valueScore = 30;
  else if (p <= 50) valueScore = 24;
  else if (p <= 65) valueScore = 17;
  else if (p <= 80) valueScore = 9;
  else valueScore = 3;

  let drawdownScore = 0;
  const dd = Math.abs(
    Math.min(0, s.drawdownFromHigh ?? 0)
  );

  if (dd >= 40) drawdownScore = 25;
  else if (dd >= 30) drawdownScore = 20;
  else if (dd >= 20) drawdownScore = 15;
  else if (dd >= 10) drawdownScore = 10;
  else if (dd >= 5) drawdownScore = 5;

  let momentumScore = 0;

  if (s.return20d !== null && s.return20d > 0) {
    momentumScore += 10;
  }

  if (s.return60d !== null && s.return60d > 0) {
    momentumScore += 10;
  }

  if (s.aboveMA20 === true) {
    momentumScore += 5;
  }

  let trendScore = 0;

  if (s.aboveMA50 === true) {
    trendScore += 5;
  }

  if (s.aboveMA200 === true) {
    trendScore += 10;
  }

  const total = Math.min(
    100,
    valueScore +
    drawdownScore +
    momentumScore +
    trendScore
  );

  let action;

  if (
    total >= 70 &&
    (s.aboveMA20 === true ||
      (s.return20d !== null && s.return20d > 0))
  ) {
    action = "可考慮分批布局";
  } else if (total >= 45) {
    action = "等待回檔或止跌確認";
  } else {
    action = "觀望，避免追高";
  }

  const reasons = [];

  reasons.push(`歷史估值 ${valueScore}/35 分`);
  reasons.push(`距離歷史高點 ${drawdownScore}/25 分`);
  reasons.push(`短中期動能 ${momentumScore}/25 分`);
  reasons.push(`中長期趨勢 ${trendScore}/15 分`);

  if (s.return20d < 0 && s.return60d < 0) {
    reasons.push("20日及60日報酬率均為負值，仍須留意下跌趨勢");
  }

  if (s.aboveMA200 === false) {
    reasons.push("價格低於200日均線，長期趨勢尚未確認轉強");
  }

  return {
    metal: name,

    score: total,

    action,

    confidence: "中",

    components: {
      value: valueScore,
      drawdown: drawdownScore,
      momentum: momentumScore,
      trend: trendScore
    },

    reasons
  };
}

// ---------- 數據邏輯驗證 ----------

function validateMarket(market) {
  const errors = [];

  for (const name of ["gold", "silver"]) {
    const s = market[name];

    if (!s || !(s.currentPrice > 0)) {
      errors.push(`${name} 現價無效`);
      continue;
    }

    if (
      s.low !== undefined &&
      s.high !== undefined &&
      s.low > s.high
    ) {
      errors.push(`${name} 歷史高低點順序錯誤`);
    }

    if (
      s.low !== undefined &&
      s.currentPrice < s.low
    ) {
      errors.push(`${name} 現價低於歷史樣本低點`);
    }

    if (
      s.high !== undefined &&
      s.currentPrice > s.high
    ) {
      errors.push(`${name} 現價高於歷史樣本高點`);
    }

    if (
      s.median !== undefined &&
      s.currentPrice > s.median
    ) {
      // 這是資訊，不是錯誤
      s.medianPosition = "高於歷史樣本中位數";
    } else if (
      s.median !== undefined &&
      s.currentPrice < s.median
    ) {
      s.medianPosition = "低於歷史樣本中位數";
    } else {
      s.medianPosition = "接近歷史樣本中位數";
    }
  }

  return errors;
}

// ---------- 取得完整市場資料 ----------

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
  const fx = Number(spot.fx_rate);
  const twdGold = Number(spot.xau?.price);

  if (!(gold > 0 && silver > 0)) {
    throw new Error("XAUS 即時金銀價格資料不完整");
  }

  const gp = normalizeHistory(goldHistory.points);
  const sp = normalizeHistory(silverHistory.points);

  const goldStats = stats(gp, gold);
  const silverStats = stats(sp, silver);

  const ratios = historicalRatio(gp, sp);
  const currentRatio = gold / silver;

  const rStats = ratioStats(ratios, currentRatio);

  const market = {
    time: new Date().toISOString(),

    source: "XAUS + Standard Bullion",

    xauUsd: gold,
    xagUsd: silver,

    ratio: currentRatio,

    usdTwd: fx > 0 ? fx : null,

    xauTwdPerOz:
      twdGold > 0
        ? twdGold
        : (fx > 0 ? gold * fx : null),

    gold: goldStats,
    silver: silverStats,

    ratioHistory: rStats,

    historyQuality: {
      gold: historyCoverage(gp),
      silver: historyCoverage(sp),

      ratio: {
        count: ratios.length,
        firstDate: ratios[0]?.date || null,
        latestDate: ratios.at(-1)?.date || null,
        spanYears: rStats.spanYears,
        sufficient: rStats.sufficient
      }
    },

    dataFreshness: {
      xausUpdated: spot.updated_at || null,
      xausState: spot.data_state?.status || null,
      standardBullionUpdated: sb.updated || null
    }
  };

  market.scores = {
    gold: scoreMetal("黃金", goldStats),
    silver: scoreMetal("白銀", silverStats)
  };

  market.validationErrors = validateMarket(market);

  return market;
}

// ---------- 固定量化結論 ----------

function formatSystemAnalysis(market) {
  const lines = [];

  for (const [key, label] of [
    ["gold", "黃金"],
    ["silver", "白銀"]
  ]) {
    const s = market[key];
    const score = market.scores[key];

    lines.push(`【${label}量化評分】`);

    if (score.score === null) {
      lines.push(`評分：無法評分`);
      lines.push(`結論：${score.action}`);
      lines.push(`原因：${score.reason}`);
      continue;
    }

    lines.push(`買進評分：${score.score}/100`);
    lines.push(`系統結論：${score.action}`);

    lines.push(
      `歷史百分位：${s.percentile5y}%`
    );

    lines.push(
      `距五年樣本高點：${s.drawdownFromHigh}%`
    );

    lines.push(
      `20日報酬：${s.return20d}%`
    );

    lines.push(
      `60日報酬：${s.return60d}%`
    );

    lines.push(
      `200日報酬：${s.return200d ?? "資料不足"}%`
    );

    lines.push(
      `現價與歷史中位數：${s.medianPosition}`
    );

    lines.push(
      `評分細項：${score.reasons.join("；")}`
    );
  }

  const r = market.ratioHistory;

  lines.push("【金銀比量化資料】");
  lines.push(`目前金銀比：${market.ratio.toFixed(2)}`);
  lines.push(`配對樣本數：${r.count}`);
  lines.push(`配對樣本期間：${r.firstDate || "無"} 至 ${r.latestDate || "無"}`);
  lines.push(`配對樣本年數：${r.spanYears}`);
  lines.push(`樣本中位數：${r.sampleMedian?.toFixed(2) ?? "無"}`);
  lines.push(`樣本百分位：${r.samplePercentile ?? "無"}`);

  lines.push(
    `五年統計資格：${r.sufficient ? "符合" : "不符合"}`
  );

  lines.push(
    `說明：${r.sampleDescription}`
  );

  if (market.validationErrors.length) {
    lines.push("【數據檢查警告】");
    lines.push(...market.validationErrors);
  } else {
    lines.push("【數據檢查】基本邏輯檢查通過");
  }

  return lines.join("\n");
}

// ---------- AI 市場分析 ----------

async function analyze(env, market) {
  if (!env.AI) {
    throw new Error("Cloudflare AI binding 不存在");
  }

  const prompt = `
你是嚴謹、保守的黃金與白銀市場研究分析師。

請使用繁體中文。

你的工作是解釋市場資料，不是重新計算數字。

【最高優先規則】
1. 所有價格、報酬率、均線、歷史百分位及買進分數，以程式提供的數值為準。
2. 不得自行編造任何數字。
3. 不得修改程式計算的買進分數與結論。
4. 不得將樣本統計說成五年統計。
5. 金銀比歷史資料不足時，必須明確承認不足。
6. 現價高於中位數時，不得說現價低於中位數。
7. 現價低於中位數時，不得說現價高於中位數。
8. 不可只因價格下跌就判斷超跌或適合買進。
9. 不可保證未來漲跌或獲利。

【使用者策略】
黃金：長期保值底倉。
白銀：主要獲利部位。

【買進評分制度】
歷史估值35分。
距離歷史高點25分。
短中期動能25分。
中長期趨勢15分。

總分100分。

程式已經完成評分，請直接採用程式的分數與結論。

【請分析】
一、今日市場摘要。
二、黃金：價格位置、趨勢、風險。
三、白銀：價格位置、趨勢、風險。
四、金銀比：目前相對位置與資料限制。
五、白銀是否出現相對補漲條件。
六、台幣匯率影響。
七、未來應觀察的市場條件。
八、整體風險及資料可信度。

請將事實與推論分開。

請不要重複輸出大量數字。
不要自行提出沒有資料支持的價格關卡。

【完整程式計算資料】
${JSON.stringify(market)}
`;

  const result = await env.AI.run(MODEL, {
    messages: [
      {
        role: "system",
        content:
          "你是重視數據正確性、風險管理與歷史統計的貴金屬分析師。"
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

  let response =
    result?.choices?.[0]?.message?.content ??
    result?.response ??
    result?.result ??
    null;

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

  if (!response) {
    const choice = result?.choices?.[0];

    throw new Error(
      "AI 沒有產生正式回答。" +
      ` finish_reason=${choice?.finish_reason || "unknown"}` +
      `，usage=${JSON.stringify(result?.usage || {})}`
    );
  }

  if (result?.choices?.[0]?.finish_reason === "length") {
    throw new Error("AI 回答達到輸出上限，報告可能不完整");
  }

  return response;
}

// ---------- LINE 推播 ----------

async function pushLine(env, message) {
  const userId = await env.SETTINGS.get("LINE_USER_ID");

  if (!userId) {
    throw new Error("尚未取得 LINE_USER_ID");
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

// ---------- 每日分析 ----------

async function dailyReport(env) {
  let stage = "初始化";

  try {
    stage = "取得市場資料";

    const market = await getMarketData();

    stage = "AI 市場分析";

    const aiReport = await analyze(env, market);

    const systemReport = formatSystemAnalysis(market);

    const message =
      `【AI 金銀市場每日分析 v2】\n` +
      `資料時間：${market.time}\n\n` +

      `黃金 XAU/USD：${market.xauUsd}\n` +
      `白銀 XAG/USD：${market.xagUsd}\n` +
      `金銀比：${market.ratio.toFixed(2)}\n` +
      `USD/TWD：${market.usdTwd ?? "資料不足"}\n\n` +

      `【AI 市場解讀】\n${aiReport}\n\n` +

      `【程式量化評分與數據驗證】\n${systemReport}\n\n` +

      `資料來源：XAUS、Standard Bullion\n` +
      `提醒：量化評分為技術參考，不保證未來表現。`;

    stage = "儲存報告";

    await env.SETTINGS.put("LAST_REPORT", message);

    await env.SETTINGS.put(
      "LAST_MARKET",
      JSON.stringify(market)
    );

    await env.SETTINGS.put(
      "LAST_REPORT_TIME",
      new Date().toISOString()
    );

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

      await env.SETTINGS.delete("LAST_REPORT_ERROR");

      return {
        success: true,
        linePush: true,
        market,
        scores: market.scores,
        report: message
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
        scores: market.scores,
        report: message
      };
    }

  } catch (error) {
    const detail = {
      stage,
      error: error.message || String(error),
      time: new Date().toISOString()
    };

    await env.SETTINGS.put(
      "LAST_REPORT_ERROR",
      JSON.stringify(detail)
    );

    throw new Error(
      `每日分析失敗（${stage}）：${detail.error}`
    );
  }
}

// ---------- LINE Webhook ----------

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
      await env.SETTINGS.put("LINE_USER_ID", userId);
    }
  }

  return new Response("OK");
}

// ---------- 每小時行情監控 ----------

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
    const aiReport = await analyze(env, market);
    const systemReport = formatSystemAnalysis(market);

    await pushLine(
      env,
      `【金銀市場重大變化提醒】\n` +
      `黃金變動：${goldMove.toFixed(2)}%\n` +
      `白銀變動：${silverMove.toFixed(2)}%\n` +
      `金銀比變動：${ratioMove.toFixed(2)}%\n\n` +
      `${aiReport}\n\n` +
      `【程式量化評分】\n${systemReport}`
    );
  }
}

// ---------- Worker 主程式 ----------

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    try {
      if (
        url.pathname === "/webhook" &&
        request.method === "POST"
      ) {
        return await webhook(request, env);
      }

      if (url.pathname === "/api/health") {
        return json({
          status: "ok",
          ai: Boolean(env.AI),
          kv: Boolean(env.SETTINGS),
          assets: Boolean(env.ASSETS)
        });
      }

      if (url.pathname === "/api/market") {
        const market = await getMarketData();

        return json({
          success: true,
          market
        });
      }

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
