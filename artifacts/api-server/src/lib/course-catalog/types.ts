/**
 * 結構化課程目錄的型別（11_18Agent.md §6.4、§6.5）。
 *
 * 來源是 `course-catalog/<學期>.json`，由 scripts/src/import-yzu-courses.ts
 * 從元智公開訪客查詢頁與官方課綱頁產生。那份檔案是公開頁面的鏡像：
 * 時間保留原始代碼、沒有名額、沒有先修規則、學分抓不到就是 null。
 *
 * 這裡刻意沒有「人數上限」與「先修／擋修／限修」欄位。
 * 公開頁面沒有這些資料，留一個永遠是 null 的欄位會讓規劃器誤以為
 * 「已確認沒有限制」，而正確的狀態是「無法確認」（§9.2 的 RULES_UNAVAILABLE）。
 */

export type CatalogOffering = {
  courseCode: string;
  classCode: string;
  courseName: string;
  englishName: string;
  /** 開課系級原文，例如「電機工程學系學士班 1年級」。 */
  departmentAndGrade: string;
  /** 從系級文字取出的年級；取不到是 0。 */
  grade: number;
  /** 選別：系必修、必選修、選修… */
  category: string;
  /** null＝官方課綱頁沒給或抓取失敗。不得推測。 */
  credits: number | null;
  teachingHours: number | null;
  /** 網站原始時間代碼，未經解讀。 */
  scheduleCodes: string[];
  instructor: string;
  labels: string[];
  details: string[];
  syllabusUrl: string;
};

export type CatalogFile = {
  semester: string;
  departmentCode: string;
  departmentName: string;
  source: string;
  creditSource: string;
  fetchedAt: string;
  sourceSha256: string;
  reviewStatus: string;
  offerings: CatalogOffering[];
};

export type StoredOffering = CatalogOffering & {
  /** `${semester}:${courseCode}:${classCode}` */
  id: string;
  semester: string;
  departmentCode: string;
  /** 無法解讀的時間代碼。非空代表這門課的時間不可當作已知。 */
  unparsedScheduleCodes: string[];
};

export type CatalogStatus = {
  semester: string;
  fetchedAt: string;
  importedAt: string;
  sourceSha256: string;
  offeringCount: number;
  /** 缺學分的班別數；大於 0 時規劃器不能保證學分計算完整。 */
  missingCreditCount: number;
  /** 距離抓取日期的天數。 */
  ageDays: number;
  /** 超過 STALE_AFTER_DAYS 就視為過舊，回答時必須提醒重新匯入。 */
  stale: boolean;
};

/**
 * 課程資料的保鮮期。
 *
 * 選課期間課程會異動，一份兩個月前抓的開課清單不該被當成現況使用。
 * 過期不是停止回答，而是必須明說「這份資料是某日抓的，請以 Portal 為準」。
 */
export const STALE_AFTER_DAYS = 60;

class CatalogFormatError extends Error {
  constructor(message: string) {
    super(`course-catalog 檔案格式不符：${message}`);
    this.name = "CatalogFormatError";
  }
}

function asRecord(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new CatalogFormatError(`${where} 必須是物件`);
  }
  return value as Record<string, unknown>;
}

function asString(value: unknown, where: string): string {
  if (typeof value !== "string") {
    throw new CatalogFormatError(`${where} 必須是字串`);
  }
  return value;
}

function asOptionalNumber(value: unknown, where: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new CatalogFormatError(`${where} 必須是非負數或 null`);
  }
  return value;
}

function asStringArray(value: unknown, where: string): string[] {
  if (!Array.isArray(value)) {
    throw new CatalogFormatError(`${where} 必須是陣列`);
  }
  return value.map((item, index) => asString(item, `${where}[${index}]`));
}

/**
 * 嚴格驗證目錄檔案。
 *
 * 寧可在匯入時用明確的錯誤訊息停下來，也不要讓一個欄位錯位的檔案
 * 悄悄變成「某門課 0 學分」這種會被學生當真的數字。
 */
export function parseCatalogFile(input: unknown): CatalogFile {
  const root = asRecord(input, "最外層");
  const semester = asString(root["semester"], "semester");
  if (!/^\d{2,3}-[1-6]$/.test(semester)) {
    throw new CatalogFormatError(`semester 格式錯誤：${semester}`);
  }

  const rawOfferings = root["offerings"];
  if (!Array.isArray(rawOfferings) || rawOfferings.length === 0) {
    throw new CatalogFormatError("offerings 必須是非空陣列");
  }

  const offerings = rawOfferings.map((item, index) => {
    const where = `offerings[${index}]`;
    const record = asRecord(item, where);
    return {
      courseCode: asString(record["courseCode"], `${where}.courseCode`),
      classCode: asString(record["classCode"], `${where}.classCode`),
      courseName: asString(record["courseName"], `${where}.courseName`),
      englishName: asString(record["englishName"] ?? "", `${where}.englishName`),
      departmentAndGrade: asString(
        record["departmentAndGrade"] ?? "",
        `${where}.departmentAndGrade`,
      ),
      grade: asOptionalNumber(record["grade"], `${where}.grade`) ?? 0,
      category: asString(record["category"] ?? "", `${where}.category`),
      credits: asOptionalNumber(record["credits"], `${where}.credits`),
      teachingHours: asOptionalNumber(
        record["teachingHours"],
        `${where}.teachingHours`,
      ),
      scheduleCodes: asStringArray(
        record["scheduleCodes"] ?? [],
        `${where}.scheduleCodes`,
      ),
      instructor: asString(record["instructor"] ?? "", `${where}.instructor`),
      labels: asStringArray(record["labels"] ?? [], `${where}.labels`),
      details: asStringArray(record["details"] ?? [], `${where}.details`),
      syllabusUrl: asString(record["syllabusUrl"] ?? "", `${where}.syllabusUrl`),
    } satisfies CatalogOffering;
  });

  const seen = new Set<string>();
  for (const offering of offerings) {
    const key = `${offering.courseCode}-${offering.classCode}`;
    if (seen.has(key)) {
      throw new CatalogFormatError(`出現重複的課號班別：${key}`);
    }
    seen.add(key);
  }

  return {
    semester,
    departmentCode: asString(root["departmentCode"], "departmentCode"),
    departmentName: asString(root["departmentName"] ?? "", "departmentName"),
    source: asString(root["source"] ?? "", "source"),
    creditSource: asString(root["creditSource"] ?? "", "creditSource"),
    fetchedAt: asString(root["fetchedAt"], "fetchedAt"),
    sourceSha256: asString(root["sourceSha256"] ?? "", "sourceSha256"),
    reviewStatus: asString(root["reviewStatus"] ?? "", "reviewStatus"),
    offerings,
  };
}
