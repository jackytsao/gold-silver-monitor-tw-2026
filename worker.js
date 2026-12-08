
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

  // 日期字串 YYYY-MM-DD 直接保留，避免時區轉換造成日期偏移
  if (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value)
  ) {
    return value;
  }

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

    // 同一天若有多筆，保留最後讀取到的有效紀錄
    map.set(date, { date, price });
  }

  return [...map.values()].sort((a, b) =>
    a.date.localeCompare(b.date)
  );
}

function dateNumber(date) {
  return Date.parse(`${date}T00:00:00Z`);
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

  const first = dateNumber(points[0].date);
  const last = dateNumber(points.at(-1).date);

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

function formatNumber(value, digits = 2) {
  return Number.isFinite(value)
    ? value.toLocaleString("en-US", {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits
      })
    : "資料不足";
}

// ---------- 歷史統計 ----------

function stats(points, currentPrice) {
  const values = points.map(p => p.price);
  const coverage = historyCoverage(points);

  if (values.length < 30) {
    return {
      ...coverage,
      sufficient: false,
      currentPrice,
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

  const q25 = sorted[
    Math.floor((sorted.length - 1) * 0.25)
  ];

  const q75 = sorted[
    Math.floor((sorted.length - 1) * 0.75)
  ];

  let pricePosition = "無法判斷";

  if (currentPrice < q25) {
    pricePosition = "低於Q1，位於歷史價格較低區域";
  } else if (currentPrice < median(values)) {
    pricePosition = "介於Q1與中位數之間";
  } else if (currentPrice <= q75) {
    pricePosition = "介於中位數與Q3之間";
  } else {
    pricePosition = "高於Q3，位於歷史價格較高區域";
  }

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
    q25,
    q75,

    percentile5y: percentile,

    drawdownFromHigh,

    aboveMA20:
      ma20 === null ? null : currentPrice > ma20,

    aboveMA50:
      ma50 === null ? null : currentPrice > ma50,

    aboveMA200:
      ma200 === null ? null : currentPrice > ma200,

    medianPosition:
      currentPrice > median(values)
        ? "高於歷史樣本中位數"
        : currentPrice < median(values)
          ? "低於歷史樣本中位數"
          : "等於歷史樣本中位數",

    pricePosition
  };
}

// ---------- 金銀比歷史配對 ----------

// 優先使用完全相同日期。
// 若日期不同，最多容許相差 3 天，選擇日期最近的紀錄。
// 每筆黃金及白銀紀錄都只能使用一次，避免重複配對。

function historicalRatio(gold, silver) {
  const usedSilver = new Set();
  const ratios = [];

  let exactMatches = 0;
  let nearbyMatches = 0;

  const maxGapDays = 3;

  for (const g of gold) {
    const gTime = dateNumber(g.date);

    let bestIndex = -1;
    let bestGap = Infinity;

    // 先尋找完全相同日期
    for (let i = 0; i < silver.length; i++) {
      if (usedSilver.has(i)) continue;

      if (silver[i].date === g.date) {
        bestIndex = i;
        bestGap = 0;
        break;
      }
    }

    // 找不到完全相同日期，再尋找最近日期
    if (bestIndex === -1) {
      for (let i = 0; i < silver.length; i++) {
        if (usedSilver.has(i)) continue;

        const gap = Math.abs(
          dateNumber(silver[i].date) - gTime
        ) / 86400000;

        if (
          gap <= maxGapDays &&
          gap < bestGap
        ) {
          bestGap = gap;
          bestIndex = i;
        }
      }
    }

    if (bestIndex === -1) continue;

    const s = silver[bestIndex];

    if (!(g.price > 0 && s.price > 0)) continue;

    usedSilver.add(bestIndex);

    if (bestGap === 0) {
      exactMatches++;
    } else {
      nearbyMatches++;
    }

    ratios.push({
      date: g.date,
      goldDate: g.date,
      silverDate: s.date,
      dateGapDays: bestGap,
      ratio: g.price / s.price
    });
  }

  ratios.sort((a, b) =>
    a.date.localeCompare(b.date)
  );

  return {
    points: ratios,
    exactMatches,
    nearbyMatches,
    unmatchedGold: gold.length - ratios.length,
    unmatchedSilver: silver.length - usedSilver.size,
    maxGapDays
  };
}

function ratioStats(pairing, current) {
  const ratios = pairing.points;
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
      (
        (values.at(-1) /
          values[values.length - 1 - n] - 1) * 100
      ).toFixed(2)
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

    sampleLow: values.length
      ? Math.min(...values)
      : null,

    sampleHigh: values.length
      ? Math.max(...values)
      : null,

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

    exactMatches: pairing.exactMatches,
    nearbyMatches: pairing.nearbyMatches,
    unmatchedGold: pairing.unmatchedGold,
    unmatchedSilver: pairing.unmatchedSilver,
    maxGapDays: pairing.maxGapDays,

    sampleDescription: enoughForFiveYears
      ? "配對資料符合五年統計基本條件"
      : `目前配對資料涵蓋 ${coverage.spanYears} 年，不足以代表完整五年`
  };
}

// ---------- 買進評分 ----------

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

  // 買進結論只能由程式產生，AI 不得覆寫。
  let action;

  if (
    total >= 70 &&
    (
      s.aboveMA20 === true ||
      (s.return20d !== null && s.return20d > 0)
    )
  ) {
    action = "可考慮分批布局";
  } else if (total >= 45) {
    action = "等待回檔或止跌確認";
  } else {
    action = "觀望，避免追高";
  }

  const reasons = [
    `歷史估值 ${valueScore}/35 分`,
    `距離歷史高點 ${drawdownScore}/25 分`,
    `短中期動能 ${momentumScore}/25 分`,
    `中長期趨勢 ${trendScore}/15 分`
  ];

  if (
    s.return20d < 0 &&
    s.return60d < 0
  ) {
    reasons.push(
      "20日及60日報酬率均為負值，仍須留意下跌趨勢"
    );
  }

  if (s.aboveMA200 === false) {
    reasons.push(
      "價格低於200日均線，長期趨勢尚未確認轉強"
    );
  }

  if (p > 75) {
    reasons.push(
      "歷史價格分位偏高，不宜解讀為長期低估"
    );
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
      Number.isFinite(s.median) &&
      Number.isFinite(s.currentPrice)
    ) {
      s.medianPosition =
        s.currentPrice > s.median
          ? "高於歷史樣本中位數"
          : s.currentPrice < s.median
            ? "低於歷史樣本中位數"
            : "等於歷史樣本中位數";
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

  const pairing = historicalRatio(gp, sp);
  const currentRatio = gold / silver;
  const rStats = ratioStats(pairing, currentRatio);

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
        count: pairing.points.length,
        firstDate: pairing.points[0]?.date || null,
        latestDate: pairing.points.at(-1)?.date || null,
        spanYears: rStats.spanYears,
        sufficient: rStats.sufficient,
        exactMatches: pairing.exactMatches,
        nearbyMatches: pairing.nearbyMatches,
        unmatchedGold: pairing.unmatchedGold,
        unmatchedSilver: pairing.unmatchedSilver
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

// ---------- 程式固定量化結論 ----------

function formatSystemAnalysis(market) {
  const lines = [];

  for (const [key, label] of [
    ["gold", "黃金"],
    ["silver", "白銀"]
  ]) {
    const s = market[key];
    const score = market.scores[key];

    lines.push(`【${label}量化評分與買進結論】`);

    if (score.score === null) {
      lines.push("評分：無法評分");
      lines.push(`系統結論：${score.action}`);
      lines.push(`原因：${score.reason}`);
      lines.push("");
      continue;
    }

    lines.push(`買進評分：${score.score}/100`);
    lines.push(`系統結論：${score.action}`);

    lines.push(
      `歷史百分位：${s.percentile5y}%`
    );

    lines.push(
      `歷史價格位置：${s.pricePosition}`
    );

    lines.push(
      `現價：${formatNumber(s.currentPrice)}`
    );

    lines.push(
      `歷史Q1：${formatNumber(s.q25)}`
    );

    lines.push(
      `歷史中位數：${formatNumber(s.median)}`
    );

    lines.push(
      `歷史Q3：${formatNumber(s.q75)}`
    );

    lines.push(
      `距歷史樣本高點回撤：${s.drawdownFromHigh}%`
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
      `20日均線：${formatNumber(s.ma20)}`
    );

    lines.push(
      `50日均線：${formatNumber(s.ma50)}`
    );

    lines.push(
      `200日均線：${formatNumber(s.ma200)}`
    );

    lines.push(
      `現價與歷史中位數：${s.medianPosition}`
    );

    lines.push(
      `評分細項：${score.reasons.join("；")}`
    );

    lines.push("");
  }

  const r = market.ratioHistory;

  lines.push("【金銀比量化資料】");
  lines.push(`目前金銀比：${formatNumber(market.ratio)}`);
  lines.push(`配對樣本數：${r.count}`);
  lines.push(
    `配對樣本期間：${r.firstDate || "無"} 至 ${r.latestDate || "無"}`
  );
  lines.push(`配對樣本年數：${r.spanYears}`);
  lines.push(`樣本中位數：${formatNumber(r.sampleMedian)}`);
  lines.push(`樣本低點：${formatNumber(r.sampleLow)}`);
  lines.push(`樣本高點：${formatNumber(r.sampleHigh)}`);
  lines.push(`樣本百分位：${r.samplePercentile ?? "無"}`);
  lines.push(`完全相同日期配對：${r.exactMatches}`);
  lines.push(`相差日期配對：${r.nearbyMatches}`);
  lines.push(`未配對黃金紀錄：${r.unmatchedGold}`);
  lines.push(`未配對白銀紀錄：${r.unmatchedSilver}`);
  lines.push(`五年統計資格：${r.sufficient ? "符合" : "不符合"}`);
  lines.push(`說明：${r.sampleDescription}`);

  if (market.validationErrors.length) {
    lines.push("");
    lines.push("【數據檢查警告】");
    lines.push(...market.validationErrors);
  } else {
    lines.push("");
    lines.push("【數據檢查】基本邏輯檢查通過");
  }

  lines.push("");
  lines.push("【買進結論權限】");
  lines.push("以上黃金與白銀買進結論由程式量化評分產生。");
  lines.push("AI 僅負責市場解讀，不得覆寫或取代程式結論。");

  return lines.join("\n");
}

// ---------- AI 市場解讀 ----------

async function analyze(env, market) {
  if (!env.AI) {
    throw new Error("Cloudflare AI binding 不存在");
  }

  const prompt = `
你是嚴謹、保守的黃金與白銀市場研究分析師。

請使用繁體中文。

你的工作只有「解讀市場資料」，不得提供買進、賣出或加碼操作結論。

【最高優先規則】
1. 所有價格、報酬率、均線、歷史百分位，以程式提供的數值為準。
2. 不得自行編造任何數字。
3. 不得自行計算或修改程式的買進分數。
4. 不得自行給出買進、賣出、加碼、減碼或分批布局建議。
5. 不得將樣本統計說成五年統計。
6. 金銀比歷史資料不足時，必須明確承認不足。
7. 現價高於中位數時，不得說現價低於中位數。
8. 現價低於中位數時，不得說現價高於中位數。
9. 不可只因價格下跌就判斷超跌或便宜。
10. 不可保證未來漲跌或獲利。
11. 不可把美元兌台幣上升，解讀成國際金銀價格折價。
12. 不得提出沒有資料支持的價格關卡。

【使用者策略】
黃金：長期保值底倉。
白銀：主要獲利部位。

【請分析】
一、今日市場摘要。
二、黃金：價格位置、趨勢、風險。
三、白銀：價格位置、趨勢、風險。
四、金銀比：目前相對位置與資料限制。
五、白銀相對黃金的強弱變化。
六、台幣匯率對台灣買家的換算成本影響。
七、未來應觀察的市場條件。
八、整體風險及資料可信度。

請將事實與推論分開。

不要輸出買進或賣出結論。
不要重複輸出大量數字。
不要自行提出沒有資料支持的價格關卡。

【完整程式計算資料】
${JSON.stringify(market)}
`;

  const result = await env.AI.run(MODEL, {
    messages: [
      {
        role: "system",
        content:
          "你只負責解讀市場資料，不負責產生買賣建議。必須遵守提供的數字。"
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

    stage = "AI 市場解讀";

    const aiReport = await analyze(env, market);

    const systemReport = formatSystemAnalysis(market);

    const message =
      `【AI 金銀市場每日分析 v3】\n` +
      `資料時間：${market.time}\n\n` +

      `黃金 XAU/USD：${formatNumber(market.xauUsd, 2)}\n` +
      `白銀 XAG/USD：${formatNumber(market.xagUsd, 2)}\n` +
      `金銀比：${formatNumber(market.ratio)}\n` +
      `USD/TWD：${formatNumber(market.usdTwd, 4)}\n` +
      `黃金台幣換算：${formatNumber(market.xauTwdPerOz, 0)} 元/盎司\n\n` +

      `【AI 市場解讀】\n${aiReport}\n\n` +

      `【程式量化評分與正式買進結論】\n${systemReport}\n\n` +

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
      `【AI 市場解讀】\n${aiReport}\n\n` +
      `【程式量化評分與正式結論】\n${systemReport}`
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
