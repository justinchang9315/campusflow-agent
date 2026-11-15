export type RegisteredAction = "robot-dispatch" | "sensitive-approval";

export const REGISTERED_ACTION_IDS = new Set<RegisteredAction>([
  "robot-dispatch",
  "sensitive-approval",
]);

const LOCKER = "(?:收件櫃|置物櫃|取件櫃|文件櫃|櫃門)";
const OPEN_OR_UNLOCK = "(?:解鎖|開啟|打開|開門|幫我開)";

const explicitLockerAction = new RegExp(
  `(?:${OPEN_OR_UNLOCK}.{0,12}${LOCKER}|${LOCKER}.{0,12}${OPEN_OR_UNLOCK})`,
);

const DOCUMENT = "(?:加簽單|公文|文件|表單|申請單)";
const DELIVERY = "(?:代送|配送|寄送|遞送|送交|送到|拿到|交到|幫我送|幫忙送)";

const explicitDocumentDelivery = new RegExp(
  `(?:${DELIVERY}.{0,16}${DOCUMENT}|${DOCUMENT}.{0,16}${DELIVERY})`,
);

const robotDelivery = /(?:派|叫|安排|請).{0,8}機器人.{0,12}(?:送|配送|代送|取件)|機器人.{0,12}(?:送|配送|代送|取件)/;
const addCourse = /加簽/;
const cannotAttend = /沒(?:有)?時間|無法|沒辦法|不能|不方便|回不去|不在(?:學校|校內)|人在外地|住院|請假/;
const asksForExecution = /跑(?:加簽)?流程|跑系辦|親自跑|代辦|協助.{0,8}(?:跑|送|交)|幫(?:我|忙)?.{0,8}(?:跑|送|交)/;

/**
 * 解鎖是高風險動作，必須同時出現櫃體與開啟／解鎖語意。
 * 「跑流程」「送件」或單純提到系辦，都不得推論為解鎖。
 */
export function hasExplicitLockerAction(request: string): boolean {
  return explicitLockerAction.test(request);
}

/**
 * 只處理產品已明確定義的動作說法；一般「加簽怎麼辦」仍交給校規 RAG。
 */
export function inferExplicitAction(
  request: string,
): RegisteredAction | null {
  if (hasExplicitLockerAction(request)) return "sensitive-approval";

  if (explicitDocumentDelivery.test(request) || robotDelivery.test(request)) {
    return "robot-dispatch";
  }

  const cannotPersonallyCompleteAddCourseDelivery =
    addCourse.test(request) &&
    cannotAttend.test(request) &&
    asksForExecution.test(request);

  return cannotPersonallyCompleteAddCourseDelivery ? "robot-dispatch" : null;
}

/**
 * LLM 不得僅靠猜測選擇解鎖情境。其他已註冊動作仍由後續 FSM
 * 執行風險分級與人工確認。
 */
export function enforceActionPolicy(
  request: string,
  proposedAction: RegisteredAction,
): RegisteredAction | null {
  const explicitAction = inferExplicitAction(request);
  if (explicitAction) return explicitAction;

  if (proposedAction === "sensitive-approval") return null;
  return proposedAction;
}
