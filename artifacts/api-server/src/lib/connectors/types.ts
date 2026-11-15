/**
 * 學校系統連接器的契約。
 *
 * 重點：Agent 永遠只認識這個 interface，不認識任何一所學校的實作。
 * Demo 時掛 MockSchoolConnector（fixtures），正式導入時換成 LiveSchoolConnector，
 * Agent 的程式碼一行都不用改。這個「可抽換」本身就是給評審看的架構論點。
 */

/** 學生身分。由 SSO 換來，不含密碼 — Agent 全程拿不到使用者憑證。 */
export type StudentIdentity = {
  studentId: string;
  name: string;
  department: string;
  enrollmentYear: string;
  /** 這次 session 被授權的範圍，逐項授權而非全權代理。 */
  scopes: string[];
  /** 授權到期時間；過期後 Agent 必須重新請求同意。 */
  expiresAt: string;
};

export type CreditSummary = {
  studentId: string;
  earnedCredits: number;
  requiredCredits: number;
  generalEducationCredits: number;
  generalEducationRequired: number;
  outstandingRequiredCourses: string[];
  /** 資料是什麼時候從校務系統抓的 — 陳舊資料要能被看出來。 */
  fetchedAt: string;
};

export type AppointmentSlot = {
  slotId: string;
  office: string;
  startsAt: string;
  endsAt: string;
};

export type ConnectorMode = "mock" | "live";

export interface SchoolConnector {
  readonly mode: ConnectorMode;

  /** 回傳導向學校 SSO 的網址。Agent 不處理帳密，只處理授權碼。 */
  buildAuthorizationUrl(state: string, scopes: string[]): string;

  /** 用授權碼換身分。live 實作走 OAuth2/OIDC token endpoint。 */
  exchangeAuthorizationCode(code: string): Promise<StudentIdentity>;

  getCreditSummary(identity: StudentIdentity): Promise<CreditSummary>;

  listAppointmentSlots(office: string): Promise<AppointmentSlot[]>;

  /** 有副作用的動作 — 必須先通過人工確認閘才准呼叫。 */
  bookAppointment(identity: StudentIdentity, slotId: string): Promise<{ confirmationId: string }>;
}

export class ScopeError extends Error {
  constructor(required: string) {
    super(`此動作需要 ${required} 授權，目前 session 未取得。`);
    this.name = "ScopeError";
  }
}

export function assertScope(identity: StudentIdentity, scope: string): void {
  if (!identity.scopes.includes(scope)) throw new ScopeError(scope);

  if (new Date(identity.expiresAt).getTime() < Date.now()) {
    throw new ScopeError(`${scope}（授權已於 ${identity.expiresAt} 過期）`);
  }
}
