import type { AgentVisual } from "./agent-engine";
import { buildCourseCatalogFollowUp } from "./course-catalog/offerings";

/** 模型只挑需求，按鈕內容及可送出的查詢由程式決定。 */
const choices = {
  course_catalog: {
    label: "查看開課清單",
    request: "查詢開課清單",
    relevant: /通識|國文|中文閱讀|英文|英語|外語|軍訓|國防|體育|跨域|電機乙|上課|開課|選課|課程|修課|課表|名額|\b[A-Z]{2,6}\d{3}[A-Z]?\b/i,
  },
  graduation_requirements: {
    label: "查看畢業學分要求",
    request: "電機乙組各入學年度需要多少畢業學分？",
    relevant: /畢業|學分|必修|修課|入學/,
  },
  add_course_requirements: {
    label: "查詢人工加選的申請條件",
    request: "元智的選課問題處理申請適用哪些情況？",
    relevant: /加簽|加選|滿班|額滿|選課問題處理/,
  },
  office_contact: {
    label: "查詢教務處聯絡方式",
    request: "教務處的辦公時間、地點和聯絡方式是什麼？",
    relevant: /學分抵免|加簽|成績單|教務處|課務組|註冊組|系辦|窗口/,
  },
};

export function buildAnswerFollowUps(
  proposed: readonly string[],
  question: string,
  recentRequests: readonly string[],
  semester?: string,
  evidenceSemester?: string,
): NonNullable<AgentVisual["followUps"]> {
  const normalize = (value: string) => value.normalize("NFKC").replace(/[\p{P}\s]/gu, "");
  const seen = new Set([question, ...recentRequests].map(normalize));
  const followUps: NonNullable<AgentVisual["followUps"]> = [];
  for (const id of new Set(proposed)) {
    if (!Object.hasOwn(choices, id)) continue;
    const choice = choices[id as keyof typeof choices];
    if (!choice.relevant.test(question)) continue;
    const followUp = id === "course_catalog"
      ? buildCourseCatalogFollowUp(question, semester, recentRequests, evidenceSemester)
      : { label: choice.label, request: choice.request };
    if (!followUp || seen.has(normalize(followUp.request))) continue;
    if (id === "graduation_requirements" && /畢業.{0,8}(?:幾|多少|最低|總).{0,5}學分/.test(question)) continue;
    if (id === "office_contact" && /聯絡方式|分機|電話|辦公時間|幾點上班/.test(question)) continue;
    followUps.push(followUp);
    if (followUps.length === 2) break;
  }
  return followUps;
}
