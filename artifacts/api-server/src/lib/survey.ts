/**
 * 「校園資訊查詢、機器人服務與 AI 排課需求調查」的統計錨點。
 *
 * 每個數字都寫明分子分母，理由是：原本 dashboard 的 passRate 是寫死的 0.94，
 * 無法驗證。改成有出處的比例後，產品決策與後續檢查才有依據。
 *
 * 必須同時保留的限制（簡報也要講）：
 *   - 大二占 46.3%、系所以電機相關較多、未提供抽樣方法 → 僅描述本次回覆
 *   - 問卷無唯一身分識別 → 201 份回覆不等同 201 位已驗證受訪者
 */

/** 問卷回覆份數。所有比例的分母。 */
export const SURVEY_BASE = 201;

/**
 * 本原型覆蓋的前三大需求（第一優先選擇）：
 *   查詢畢業門檻與規定 61 + 說明加簽選課流程 30 + 告知應洽處室 22 = 113
 */
export const COVERED_DEMAND_RESPONSES = 61 + 30 + 22;

/**
 * 已實作功能所對應的首要疑慮：
 *   資訊不正確 75（RAG 引用 + QA_MISS 門檻）
 * + 未經確認就操作 33（L2 人工閘）
 * + 不理解為何這樣安排 15（執行軌跡）
 * + 個資使用方式不清楚 6（scope 逐項授權）= 129
 */
export const ADDRESSED_CONCERN_RESPONSES = 75 + 33 + 15 + 6;

export const needsCoverage = COVERED_DEMAND_RESPONSES / SURVEY_BASE;
export const concernCoverage = ADDRESSED_CONCERN_RESPONSES / SURVEY_BASE;
