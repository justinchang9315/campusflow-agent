import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import { getGetStudentRecordStatusQueryKey } from "@workspace/api-client-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Icons } from "@/components/icons";

type CoursePreview = {
  academicYear: string;
  semester: "1" | "2" | "summer" | "other";
  courseCode: string;
  courseName: string;
  courseType: string;
  credits: number;
  status: "passed" | "failed" | "withdrawn" | "inProgress";
};

type Preview = {
  status: "preview";
  previewId: string;
  expiresAt: string;
  program: string | null;
  entryYear: string | null;
  confidence: number;
  officialEarnedCredits: number | null;
  officialTotalRequired: number | null;
  warnings: string[];
  rowWarningCount: number;
  unparsedRowCount: number;
  untakenRequirementCount: number;
  auditFindingCount: number;
  records: CoursePreview[];
};

type EmptyStatus = { status: "empty" };
type ConfirmedStatus = {
  status: "confirmed";
  /** 持有這份摘要的 Agent 工作區；倒數與延長都綁在它身上。 */
  workspaceId: string;
  program: string | null;
  entryYear: string | null;
  recordCount: number;
  confirmedAt: string | null;
  expiresAt: string;
  summary: {
    earnedCredits: number;
    inProgressCredits: number;
    missingRequirements: string[];
    reconciliation: {
      officialEarnedCredits: number | null;
      matches: boolean | null;
      difference: number | null;
    };
    manualConfirmationCount: number;
  };
};
type RecordStatus = EmptyStatus | ConfirmedStatus;

const COURSE_TYPE_LABELS: Record<string, string> = {
  commonRequired: "共同必修",
  generalEducation: "通識",
  collegeRequired: "院必修",
  departmentRequired: "系必修",
  requiredElective: "必選修",
  elective: "選修",
  interSchool: "校際",
  unknown: "待確認",
};

const STATUS_LABELS: Record<CoursePreview["status"], string> = {
  passed: "通過",
  failed: "未通過",
  withdrawn: "停修",
  inProgress: "修課中",
};

async function apiError(response: Response): Promise<string> {
  try {
    const data = (await response.json()) as { error?: string };
    return data.error || `請求失敗（${response.status}）`;
  } catch {
    return `請求失敗（${response.status}）`;
  }
}

/**
 * `open`／`onOpenChange` 讓外部也能打開這個對話框。
 *
 * 需要它的理由：Agent 的回答會附一顆「上傳修課資料」按鈕
 * （`visual.actions` 的 `#student-records`）。使用者讀完回答就該能直接按，
 * 不必自己找到右上角那個「我的修課資料」—— 那正是原本要靠一份
 * 五步驟說明才走得通的地方。
 */
export function StudentRecordsDialog({
  trigger,
  open: controlledOpen,
  onOpenChange,
}: {
  trigger?: ReactNode;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    setUncontrolledOpen(next);
    onOpenChange?.(next);
  };
  const [status, setStatus] = useState<RecordStatus>({ status: "empty" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [allowParse, setAllowParse] = useState(false);
  const [allowSummary, setAllowSummary] = useState(false);
  const [allowExternalLlm, setAllowExternalLlm] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetch("/api/student-records")
      .then(async (response) => {
        if (!response.ok) throw new Error(await apiError(response));
        return (await response.json()) as RecordStatus;
      })
      .then((data) => {
        if (!cancelled) setStatus(data);
      })
      .catch((error) => {
        if (!cancelled)
          toast.error(
            error instanceof Error ? error.message : "無法讀取修課資料狀態",
          );
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const consentReady = allowParse && allowSummary && allowExternalLlm;

  const upload = async () => {
    if (!consentReady) {
      toast.error("請先閱讀並勾選三項資料使用同意");
      return;
    }
    if (!file) {
      toast.error("請先選擇 PDF 檔案");
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast.error("檔案不可超過 5 MB");
      return;
    }

    setLoading(true);
    try {
      // 同意項目一併送出：伺服器自己再檢查一次，缺一項就不解析。
      // PDF 走 raw body，所以同意用查詢參數帶。
      const consent = new URLSearchParams({
        allowParse: String(allowParse),
        allowSummary: String(allowSummary),
        allowExternalLlm: String(allowExternalLlm),
      });
      const response = await fetch(
        `/api/student-records/parse?${consent.toString()}`,
        {
          method: "POST",
          headers: { "content-type": "application/pdf" },
          body: file,
        },
      );
      if (!response.ok) throw new Error(await apiError(response));
      const result = (await response.json()) as Preview;
      setPreview(result);
      toast.success(`已解析 ${result.records.length} 筆修課紀錄，請先確認內容`);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "PDF 解析失敗");
    } finally {
      setLoading(false);
    }
  };


  /**
   * 這個對話框用手寫 fetch，繞過了 react-query 的快取。
   *
   * 不主動讓狀態查詢失效的話，頁首的倒數元件要等到下一次輪詢才會發現
   * 摘要已經確認或已經清除 —— 學生按完確認卻看不到剩餘時間。
   *
   * （封測待辦清單 §4.3：這個對話框應該改用已產生的 client，
   *   屆時這個函式就不需要了。）
   */
  const syncRecordStatus = () => {
    queryClient.invalidateQueries({
      queryKey: getGetStudentRecordStatusQueryKey(),
    });
  };

  const confirm = async () => {
    if (!preview) return;
    setLoading(true);
    try {
      const response = await fetch("/api/student-records/confirm", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ previewId: preview.previewId }),
      });
      if (!response.ok) throw new Error(await apiError(response));
      const result = (await response.json()) as ConfirmedStatus;
      setStatus(result);
      setPreview(null);
      setFile(null);
      syncRecordStatus();
      toast.success("修課資料已確認", {
        description:
          "現在可以直接說「幫我排下學期的課表」，或按下面的「開始規劃選課」。",
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "確認失敗");
    } finally {
      setLoading(false);
    }
  };

  /**
   * 真的把伺服器端的資料刪掉，而不是只重設畫面。
   *
   * 只做 setStatus({status:"empty"}) 的話，伺服器仍持有已確認摘要並繼續用它
   * 回答 —— 畫面顯示「沒有資料」但 Agent 還在用舊資料，這是最糟的狀態。
   */
  const clearOnServer = async (): Promise<boolean> => {
    const response = await fetch("/api/student-records", { method: "DELETE" });
    if (!response.ok) throw new Error(await apiError(response));
    setStatus({ status: "empty" });
    setPreview(null);
    setFile(null);
    setAllowParse(false);
    setAllowSummary(false);
    setAllowExternalLlm(false);
    if (inputRef.current) inputRef.current.value = "";
    syncRecordStatus();
    return true;
  };

  const clear = async () => {
    if (!window.confirm("確定要清除目前工作階段的修課資料嗎？")) return;
    setLoading(true);
    try {
      await clearOnServer();
      toast.success("私人修課資料已清除");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "清除失敗");
    } finally {
      setLoading(false);
    }
  };

  const restart = async () => {
    setLoading(true);
    try {
      await clearOnServer();
      toast.success("已清除舊資料，請重新上傳");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "清除舊資料失敗");
    } finally {
      setLoading(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
{controlledOpen === undefined ? (
              <DialogTrigger asChild>
        {trigger ?? (
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2 text-xs"
          >
            <Icons.fileUp className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">我的修課資料</span>
          </Button>
        )}
      </DialogTrigger>
      ) : null}
      <DialogContent className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>我的修課資料</DialogTitle>
          <DialogDescription>
            上傳校務系統匯出的「畢業資格審查個人詳細報表」PDF，協助計算學分與安排課程。
          </DialogDescription>
        </DialogHeader>

        {status.status === "confirmed" && !preview ? (
          <div className="space-y-4">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 dark:border-emerald-900 dark:bg-emerald-950">
              <div className="flex items-start gap-3">
                <Icons.checkCircle className="mt-0.5 h-5 w-5 shrink-0 text-emerald-600" />
                <div>
                  <p className="font-medium text-emerald-900 dark:text-emerald-200">
                    已啟用個人化修課摘要
                  </p>
                  <p className="mt-1 text-sm text-emerald-800/80 dark:text-emerald-300/80">
                    {status.entryYear
                      ? `${status.entryYear} 學年度入學 · `
                      : ""}
                    {status.recordCount} 筆紀錄 · 已取得{" "}
                    {status.summary.earnedCredits} 學分
                    {status.summary.inProgressCredits > 0
                      ? ` · 修課中 ${status.summary.inProgressCredits} 學分`
                      : ""}
                  </p>
                </div>
              </div>
            </div>

            {/*
              進入專屬規劃頁的入口。
              放在這裡而不是聊天頁的工具列，是因為它只有在摘要已確認之後
              才有意義 —— 沒有摘要的規劃頁只能顯示「請先上傳」。
            */}
            <div className="rounded-xl border bg-card p-4">
              <p className="text-sm font-medium">排這學期的課表</p>
              <p className="mt-1 text-xs text-muted-foreground">
                依你確認過的修課紀錄、畢業缺口與這個學期實際開課的課程，
                由程式排出可比較、可修改的 Plan A／B／C。全程不呼叫語言模型，
                也不會替你送出任何選課。
              </p>
              <Button asChild size="sm" className="mt-3">
                <Link to={`/workspace/${status.workspaceId}`}>
                  <Icons.calendar className="mr-1.5 h-3.5 w-3.5" />
                  開始規劃選課
                </Link>
              </Button>
            </div>

            {status.summary.missingRequirements.length > 0 && (
              <div>
                <h3 className="mb-2 text-sm font-semibold">
                  程式初步計算的缺口
                </h3>
                <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
                  {status.summary.missingRequirements.map((item) => (
                    <li key={item}>{item}</li>
                  ))}
                </ul>
              </div>
            )}

            <p className="rounded-lg bg-muted p-3 text-xs leading-relaxed text-muted-foreground">
              這份摘要只在目前登入工作階段的伺服器記憶體中保留，最晚於
              {new Date(status.expiresAt).toLocaleString("zh-TW")}{" "}
              自動失效。現在可關閉此視窗並用自己的情況詢問選課問題。
              <br />
              請注意：摘要本身會失效，但你問過的問題與系統給的回答（含其中引用的學分數字）
              會保留在對話紀錄裡，直到你刪除該對話。
            </p>

            <div className="flex flex-wrap justify-end gap-2">
              <Button variant="outline" onClick={restart} disabled={loading}>
                重新上傳
              </Button>
              <Button
                variant="destructive"
                className="gap-1.5"
                onClick={clear}
                disabled={loading}
              >
                <Icons.trash className="h-4 w-4" />
                清除資料並撤回同意
              </Button>
            </div>
          </div>
        ) : preview ? (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-xl border bg-muted/30 p-3 text-sm sm:grid-cols-4">
              <div>
                <span className="block text-xs text-muted-foreground">
                  入學年度
                </span>
                {preview.entryYear ?? "無法辨識"}
              </div>
              <div>
                <span className="block text-xs text-muted-foreground">
                  修課紀錄
                </span>
                {preview.records.length} 筆
              </div>
              <div>
                <span className="block text-xs text-muted-foreground">
                  解析信心
                </span>
                {(preview.confidence * 100).toFixed(1)}%
              </div>
              <div>
                <span className="block text-xs text-muted-foreground">
                  報表累計
                </span>
                {preview.officialEarnedCredits ?? "未提供"} 學分
              </div>
            </div>

            {(preview.warnings.length > 0 ||
              preview.rowWarningCount > 0 ||
              preview.unparsedRowCount > 0) && (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
                <p className="font-medium">確認前請注意</p>
                {preview.warnings.map((warning) => (
                  <p key={warning} className="mt-1">
                    • {warning}
                  </p>
                ))}
                {preview.rowWarningCount > 0 && (
                  <p className="mt-1">
                    • {preview.rowWarningCount} 個欄位需要留意
                  </p>
                )}
              </div>
            )}

            <div className="max-h-72 overflow-auto rounded-lg border">
              <table className="w-full min-w-[680px] text-left text-xs">
                <thead className="sticky top-0 bg-muted">
                  <tr>
                    <th className="px-3 py-2 font-medium">學期</th>
                    <th className="px-3 py-2 font-medium">課號</th>
                    <th className="px-3 py-2 font-medium">課程名稱</th>
                    <th className="px-3 py-2 font-medium">類別</th>
                    <th className="px-3 py-2 font-medium">學分</th>
                    <th className="px-3 py-2 font-medium">狀態</th>
                  </tr>
                </thead>
                <tbody className="divide-y">
                  {preview.records.map((record, index) => (
                    <tr
                      key={`${record.courseCode}-${record.academicYear}-${record.semester}-${index}`}
                    >
                      <td className="whitespace-nowrap px-3 py-2">
                        {record.academicYear}-{record.semester}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2 font-mono">
                        {record.courseCode}
                      </td>
                      <td className="px-3 py-2">{record.courseName}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {COURSE_TYPE_LABELS[record.courseType] ??
                          record.courseType}
                      </td>
                      <td className="px-3 py-2">{record.credits}</td>
                      <td className="whitespace-nowrap px-3 py-2">
                        {STATUS_LABELS[record.status]}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <p className="text-xs text-muted-foreground">
              請確認課程、學分及狀態大致正確。按下確認後，系統才會建立不含姓名、學號與數值成績的必要摘要。
            </p>
            <div className="flex justify-end gap-2">
              <Button
                variant="outline"
                onClick={() => setPreview(null)}
                disabled={loading}
              >
                返回重選
              </Button>
              <Button onClick={confirm} disabled={loading}>
                {loading ? "確認中…" : "我已確認，啟用個人化建議"}
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-lg border bg-muted/30 p-3 text-sm leading-relaxed text-muted-foreground">
              <p className="font-medium text-foreground">上傳前請先了解</p>
              <p className="mt-1">
                只接受含文字層、相同版型且未加密的 PDF，檔案上限 5 MB、10
                頁。原始 PDF 不會寫入硬碟、資料庫、RAG 或對話紀錄。
              </p>
            </div>

            <div className="space-y-2.5 text-sm">
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={allowParse}
                  onChange={(event) => setAllowParse(event.target.checked)}
                />
                <span>
                  我同意系統在伺服器記憶體中解析這份
                  PDF，並在解析後釋放原始檔案。
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={allowSummary}
                  onChange={(event) => setAllowSummary(event.target.checked)}
                />
                <span>
                  我同意在確認預覽後，於目前工作階段使用去識別化的必要修課摘要。
                </span>
              </label>
              <label className="flex items-start gap-2">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={allowExternalLlm}
                  onChange={(event) =>
                    setAllowExternalLlm(event.target.checked)
                  }
                />
                <span>
                  我了解回答個人化問題時，必要摘要可能傳送給系統目前設定的外部
                  LLM；每次只傳送與該問題相關的片段，摘要不含姓名、學號及數值成績。
                </span>
              </label>
            </div>

            <div className="rounded-xl border border-dashed p-4">
              <input
                ref={inputRef}
                type="file"
                accept="application/pdf,.pdf"
                className="block w-full text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-2 file:text-sm file:font-medium file:text-primary"
                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
              />
            </div>

            <div className="flex justify-end">
              <Button
                className="gap-1.5"
                onClick={upload}
                disabled={loading || !consentReady || !file}
              >
                <Icons.fileUp className="h-4 w-4" />
                {loading ? "解析中…" : "上傳並預覽"}
              </Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
