/**
 * 結構化開課目錄的唯讀 API（11_18Agent.md §13）。
 *
 * 這些是**公開資料**（公開查詢頁與官方課綱頁的鏡像），不是個人資料。
 * 但仍然要求登入：封閉試用階段不打算提供一個匿名可抓的課程 API，
 * 那會變成替學校的查詢頁做一個沒人負責維護的鏡像站。
 *
 * 回傳一律附上 status（抓取日期與保鮮狀態）。課程會異動，一份兩個月前
 * 抓的清單不該被當成現況使用 —— 這一點必須由資料本身帶著，而不是
 * 靠前端記得顯示。
 */
import { Router, type IRouter } from "express";
import {
  GetCourseOfferingParams,
  ListCourseOfferingsQueryParams,
} from "@workspace/api-zod";
import {
  findOffering,
  getCatalogStatus,
  listImportedSemesters,
  listOfferings,
} from "../lib/course-catalog/repository";
import { requireAuth } from "../middlewares/require-auth";

const router: IRouter = Router();

router.use("/course-offerings", requireAuth);

router.use("/course-catalog", requireAuth);

/**
 * 哪些學期有目錄可用。
 *
 * 註冊在 /course-offerings/:offeringId 之外的路徑，所以不會被那條
 * 路徑參數吃掉。規劃表單需要它：讓學生選一個沒有目錄的學期，
 * 他會得到一張空課表而不知道原因。
 */
router.get("/course-catalog/semesters", (_req, res) => {
  res.json({ semesters: listImportedSemesters() });
});

router.get("/course-offerings", (req, res) => {
  const query = ListCourseOfferingsQueryParams.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: "請指定學期，例如 semester=115-2。" });
    return;
  }

  const status = getCatalogStatus(query.data.semester);
  if (!status) {
    res.status(404).json({
      error: `目前沒有 ${query.data.semester} 的開課資料。這個學期的目錄還沒匯入。`,
    });
    return;
  }

  const offerings = listOfferings(query.data.semester, {
    ...(query.data.grade === undefined ? {} : { grade: query.data.grade }),
  });

  res.json({ semester: query.data.semester, offerings, status });
});

router.get("/course-offerings/:offeringId", (req, res) => {
  const params = GetCourseOfferingParams.safeParse(req.params);
  if (!params.success) {
    res.status(404).json({ error: "找不到這個班別。" });
    return;
  }

  const offering = findOffering(params.data.offeringId);
  if (!offering) {
    res.status(404).json({ error: "找不到這個班別。" });
    return;
  }

  res.json(offering);
});

export default router;
