import { requestedSemesters } from "../rag/hybrid";

export const ENGLISH_INSTRUCTION = /(?:英語|英文)授課/;

export function resolveOfferingSemester(
  question: string,
  previousSemester: string | undefined,
  preferredSemester: string | undefined,
  now: Date,
): string {
  const explicit = [...requestedSemesters(question)];
  if (explicit.length === 1) return explicit[0]!;
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Taipei", year: "numeric", month: "numeric",
  }).formatToParts(now);
  const currentYear = Number(parts.find((part) => part.type === "year")!.value) - 1911;
  const currentMonth = Number(parts.find((part) => part.type === "month")!.value);
  const academicYear = currentMonth >= 8 ? currentYear : currentYear - 1;
  const firstSemester = currentMonth >= 8 || currentMonth === 1;
  if (/下學期/.test(question)) return firstSemester ? `${academicYear}-2` : `${academicYear + 1}-1`;
  if (/這學期|本學期/.test(question)) return `${academicYear}-${firstSemester ? 1 : 2}`;
  return previousSemester ?? preferredSemester ?? `${academicYear}-${firstSemester ? 1 : 2}`;
}

export type MarkdownOffering = {
  code: string;
  section: string;
  name: string;
  englishName: string;
  category: string;
  credits: string;
  schedule: string[];
  english: boolean;
  readingList?: string;
  seniorPriority: boolean;
  internationalStudentsOnly: boolean;
};

export function parseCourseOfferings(markdown: string): MarkdownOffering[] {
  const courses: MarkdownOffering[] = [];
  for (const section of markdown.split(/^### /m).slice(1)) {
    const heading = section.match(/^\d{2,3}-[12]｜([A-Z0-9]+)\s+(\S+)\s+([^\r\n]+)/);
    if (!heading) continue;
    const schedule = section.match(/^- 時間／教室（網站原始代碼）：([^\r\n]+)/m)?.[1] ?? "";
    const labels = section.match(/^- 課程標註：([^\r\n]+)/m)?.[1] ?? "";
    const notes = [...section.matchAll(/^- 公開查詢補充資訊：([^\r\n]+)/gm)].map((match) => match[1]).join("\n");
    // Portal 可能重複附上同一段選課訊息，也可能在真正的書目之前留一個空標籤。
    const readingList = [...notes.matchAll(/書目[ \t]*[－—–：:\-][ \t]*(.*?)(?=大二以上同學修課|[（(]第一階段|書目[ \t]*[－—–：:\-]|$)/gm)]
      .map((match) => match[1]!.trim()).find(Boolean);
    courses.push({
      code: heading[1]!, section: heading[2]!, name: heading[3]!.trim(),
      englishName: section.match(/^- 英文名稱：([^\r\n]+)/m)?.[1]?.trim() ?? "",
      category: section.match(/^- 選別：([^\r\n]+)/m)?.[1]?.trim() ?? "",
      credits: section.match(/^- 學分：(\d+(?:\.\d+)?)/m)?.[1] ?? "未取得",
      schedule: schedule.match(/\b\d{3}\b/g) ?? [],
      english: ENGLISH_INSTRUCTION.test(labels) || /(?:英語授課|英文授課|taught in english)/i.test(notes),
      readingList,
      seniorPriority: /第一階段大四以上優先選課/.test(notes),
      internationalStudentsOnly: /限外國學生選課|international students only/i.test(notes),
    });
  }
  return courses;
}
