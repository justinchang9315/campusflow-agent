/**
 * Demo 用的假學校系統。
 *
 * 為什麼 demo 要用假的：
 *   - 真的 SSO 需要校方計中開 client_id，不是一個學生能自己申請的
 *   - 台上用真帳號登入等於在投影幕上處理真實憑證
 *   - 校務系統會當機、會改版、會擋外部 IP，現場網路更不可靠
 * 用 fixtures 反而能穩定演出「授權範圍」「資料時效」「scope 不足被擋」這些真正的論點。
 */
import type {
  AppointmentSlot,
  CreditSummary,
  SchoolConnector,
  StudentIdentity,
} from "./types";
import { assertScope } from "./types";

const FIXTURE_STUDENTS: Record<string, Omit<StudentIdentity, "scopes" | "expiresAt">> = {
  "demo-code-a": {
    studentId: "B11205033",
    name: "陳同學",
    department: "資訊工程學系",
    enrollmentYear: "112",
  },
  "demo-code-b": {
    studentId: "B11001217",
    name: "林同學",
    department: "企業管理學系（原應用數學系轉入）",
    enrollmentYear: "110",
  },
};

const FIXTURE_CREDITS: Record<string, Omit<CreditSummary, "fetchedAt">> = {
  B11205033: {
    studentId: "B11205033",
    earnedCredits: 112,
    requiredCredits: 128,
    generalEducationCredits: 24,
    generalEducationRequired: 28,
    outstandingRequiredCourses: ["作業系統", "編譯器設計"],
  },
  B11001217: {
    studentId: "B11001217",
    earnedCredits: 121,
    requiredCredits: 128,
    generalEducationCredits: 28,
    generalEducationRequired: 28,
    outstandingRequiredCourses: ["管理個案研討"],
  },
};

export class MockSchoolConnector implements SchoolConnector {
  readonly mode = "mock" as const;

  buildAuthorizationUrl(state: string, scopes: string[]): string {
    // 故意長得跟真的 OIDC 授權網址一樣，之後換 live 時前端不用改
    const params = new URLSearchParams({
      response_type: "code",
      client_id: "campusflow-demo",
      redirect_uri: "http://127.0.0.1:5173/auth/callback",
      scope: scopes.join(" "),
      state,
    });
    return `/api/school/mock-sso?${params.toString()}`;
  }

  async exchangeAuthorizationCode(code: string): Promise<StudentIdentity> {
    const student = FIXTURE_STUDENTS[code];
    if (!student) throw new Error(`未知的授權碼：${code}`);

    return {
      ...student,
      // 逐項授權：只給唯讀範圍。booking 要在人工確認時才追加。
      scopes: ["profile:read", "credits:read", "appointment:read"],
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    };
  }

  async getCreditSummary(identity: StudentIdentity): Promise<CreditSummary> {
    assertScope(identity, "credits:read");

    const credits = FIXTURE_CREDITS[identity.studentId];
    if (!credits) throw new Error(`查無學號 ${identity.studentId} 的學分資料`);

    return { ...credits, fetchedAt: new Date().toISOString() };
  }

  async listAppointmentSlots(office: string): Promise<AppointmentSlot[]> {
    const base = Date.now() + 24 * 60 * 60_000;
    return [0, 1, 2].map((index) => ({
      slotId: `slot-${index}`,
      office,
      startsAt: new Date(base + index * 60 * 60_000).toISOString(),
      endsAt: new Date(base + index * 60 * 60_000 + 30 * 60_000).toISOString(),
    }));
  }

  async bookAppointment(
    identity: StudentIdentity,
    slotId: string,
  ): Promise<{ confirmationId: string }> {
    // 這行是 demo 的重點：預設 scope 沒有 appointment:write，
    // 所以未經人工確認就呼叫一定會被擋下來。
    assertScope(identity, "appointment:write");
    return { confirmationId: `APT-${identity.studentId}-${slotId}` };
  }
}
