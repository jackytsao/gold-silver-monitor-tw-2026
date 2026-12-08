
// AI 市場分析
async function analyze(env, market) {
  const quality = market.historyQuality || {};

  const qualityWarning = [];

  if (!quality.gold?.sufficient) {
    qualityWarning.push("黃金五年歷史資料涵蓋不足");
  }

  if (!quality.silver?.sufficient) {
    qualityWarning.push("白銀五年歷史資料涵蓋不足");
  }

  if (!quality.ratio?.sufficient) {
    qualityWarning.push("金銀比五年歷史配對資料不足");
  }

  const prompt = `
你是一位嚴謹、保守的貴金屬市場分析研究員。

請使用繁體中文分析黃金與白銀。

【重要規則】

1. 不可捏造任何價格、經濟數據或歷史分位。
2. 不可把缺失資料當成正常資料。
3. 歷史資料不足時，必須降低信心程度。
4. 不可把即時報價與歷史收盤價視為同一時間。
5. 金銀比必須結合歷史分位及價格趨勢判斷。
6. 不可只靠固定金銀比門檻決定買進。
7. 不可保證獲利。

使用者策略：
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

請區分：
事實、推論、不確定性。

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
      max_completion_tokens: 1800,
      temperature: 0.2
    });
  } catch (error) {
    throw new Error(
      "Cloudflare AI 呼叫失敗：" +
      (error?.message || String(error))
    );
  }

  // 兼容 GLM Chat Completions 與其他回傳格式
  let response =
    result?.choices?.[0]?.message?.content ??
    result?.response ??
    result?.result ??
    null;

  // 部分模型可能以文字區塊陣列回傳
  if (Array.isArray(response)) {
    response = response
      .map(item => item.text || "")
      .join("\n");
  }

  if (typeof response !== "string" ||
      !response.trim()) {
    throw new Error(
      "AI 沒有回傳有效文字。回傳結構：" +
      JSON.stringify(result).slice(0, 1500)
    );
  }

  return response.trim();
}
