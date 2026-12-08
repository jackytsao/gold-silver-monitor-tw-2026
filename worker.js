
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

      // 使用新版輸出 token 參數
      max_completion_tokens: 3000,

      temperature: 0.2,

      // 關閉推理模式，避免輸出額度耗在 reasoning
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

  // 回傳內容為空時，顯示診斷資訊
  if (!response) {
    const choice = result?.choices?.[0];

    throw new Error(
      "AI 沒有產生正式回答。" +
      ` finish_reason=${choice?.finish_reason || "unknown"}` +
      `，usage=${JSON.stringify(result?.usage || {})}` +
      `，model=${result?.model || MODEL}`
    );
  }

  // 如果輸出被截斷，不把不完整報告當成正常成功
  const finishReason = result?.choices?.[0]?.finish_reason;

  if (finishReason === "length") {
    throw new Error(
      "AI 回答達到輸出上限，報告可能不完整。"
    );
  }

  return response;
}
