import express, { Router, type IRouter } from "express";
import {
  PDF_LIMITS,
  PdfRejectedError,
  parseStudentRecordPdf,
} from "../lib/student-records/pdf-parser";
import {
  clearStudentRecords,
  confirmStudentRecordPreview,
  consentComplete,
  createStudentRecordPreview,
  getStudentRecordStatus,
  type RecordConsent,
} from "../lib/student-records/session-store";
import { requireAuth } from "../middlewares/require-auth";
import { modelRateLimit } from "../middlewares/rate-limit";

const router: IRouter = Router();

router.use("/student-records", requireAuth);

/**
 * 同意以查詢參數傳入，因為 request body 是 PDF 原始位元組。
 *
 * 伺服器自己檢查，不信任前端的 checkbox：少一項就拒絕解析，
 * 這樣「上傳前已逐項同意」才是一個可驗證的事實。
 */
function readConsent(query: unknown): RecordConsent {
  const record = (query ?? {}) as Record<string, unknown>;
  const flag = (key: string) => record[key] === "true";
  return {
    parse: flag("allowParse"),
    summary: flag("allowSummary"),
    externalLlm: flag("allowExternalLlm"),
  };
}

router.get("/student-records", (req, res) => {
  res.json(getStudentRecordStatus(req.sessionToken!));
});

router.post(
  "/student-records/parse",
  // 解析 PDF 是 CPU 密集的：pdfjs 要把整份文件攤開。它不呼叫模型，
  // 但一個迴圈照樣可以把行程卡住，所以共用同一條每分鐘上限。
  modelRateLimit,
  express.raw({
    type: ["application/pdf", "application/octet-stream"],
    limit: PDF_LIMITS.maxBytes,
  }),
  async (req, res) => {
    const consent = readConsent(req.query);
    if (!consentComplete(consent)) {
      res
        .status(403)
        .json({ error: "缺少必要的資料使用同意，未進行任何解析。" });
      return;
    }

    if (!Buffer.isBuffer(req.body)) {
      res.status(415).json({ error: "請上傳 PDF 檔案。" });
      return;
    }

    try {
      const result = await parseStudentRecordPdf(new Uint8Array(req.body));
      res.json(
        createStudentRecordPreview(req.sessionToken!, result, consent),
      );
    } catch (error) {
      if (error instanceof PdfRejectedError) {
        res.status(400).json({ error: error.message });
        return;
      }
      throw error;
    }
  },
);

router.post("/student-records/confirm", (req, res) => {
  const previewId =
    req.body && typeof req.body.previewId === "string"
      ? req.body.previewId.trim()
      : "";
  if (!previewId) {
    res.status(400).json({ error: "缺少待確認的預覽資料。" });
    return;
  }

  const confirmed = confirmStudentRecordPreview(
    req.sessionToken!,
    previewId,
    req.user!.id,
  );
  if (!confirmed) {
    res.status(404).json({ error: "預覽資料不存在或已逾時，請重新上傳。" });
    return;
  }

  res.json(confirmed);
});

router.delete("/student-records", (req, res) => {
  clearStudentRecords(req.sessionToken!);
  res.status(204).end();
});

export default router;
