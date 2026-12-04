/**
 * 學生專屬 Agent Workspace 的 API（11_18Agent.md §13）。
 *
 * 三條規則貫穿整個檔案：
 *
 *   1. 擁有權由伺服器判定，不信任路徑參數。不屬於目前登入 session 的
 *      Workspace 一律回 404，不回 403 —— 403 等於確認那個 id 真的存在。
 *   2. 期限只看伺服器時間。前端的倒數只是顯示。
 *   3. 寫入都要帶 expectedVersion；版本不符回 409，不靜默覆寫（§5.4）。
 */
import { Router, type IRouter, type Response } from "express";
import {
  CancelAgentWorkspaceParams,
  CompleteAgentWorkspaceBody,
  CompleteAgentWorkspaceParams,
  ExtendAgentWorkspaceBody,
  ExtendAgentWorkspaceParams,
  GetAgentWorkspaceParams,
} from "@workspace/api-zod";
import {
  createWorkspace,
  extendWorkspace,
  findActiveWorkspaceBySession,
  findWorkspaceForOwner,
  isWorkspaceLive,
  transitionWorkspace,
} from "../lib/agent-workspace/repository";
import { toWorkspaceView } from "../lib/agent-workspace/view";
import type { Workspace } from "../lib/agent-workspace/types";
import {
  clearWorkspaceRecord,
  hasWorkspaceRecord,
} from "../lib/student-records/session-store";
import { requireAuth } from "../middlewares/require-auth";

const router: IRouter = Router();

router.use("/agent-workspaces", requireAuth);

const NOT_FOUND = "找不到這個工作區，或它已經不屬於目前的登入狀態。";
const EXPIRED = "這個工作區已經到期，私人修課摘要已清除；需要的話請重新上傳。";
const CONFLICT = "這個工作區剛剛在別的地方被更新過，請重新整理後再試一次。";

function send(res: Response, workspace: Workspace, extendedHours?: number) {
  res.json(
    toWorkspaceView(workspace, {
      recordAvailable: hasWorkspaceRecord(workspace.id),
      extendedHours: extendedHours ?? null,
    }),
  );
}

/** 路徑參數先過 zod，再比對擁有權。 */
function resolveOwned(
  id: unknown,
  userId: string,
  sessionToken: string,
): Workspace | null {
  if (typeof id !== "string" || id.length === 0) return null;
  return findWorkspaceForOwner(id, userId, sessionToken);
}

router.post("/agent-workspaces", (req, res) => {
  const existing = findActiveWorkspaceBySession(req.sessionToken!);
  if (existing) {
    send(res, existing);
    return;
  }

  const workspace = createWorkspace({
    userId: req.user!.id,
    sessionToken: req.sessionToken!,
  });
  req.log.info({ workspaceId: workspace.id }, "Agent workspace created");
  send(res, workspace);
});

router.get("/agent-workspaces/:id", (req, res) => {
  const parsed = GetAgentWorkspaceParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const workspace = resolveOwned(
    parsed.data.id,
    req.user!.id,
    req.sessionToken!,
  );
  if (!workspace) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  // 已終結的也照實回傳：狀態本身就是「已過期／已完成」的答案，
  // 回 404 會讓介面只能顯示「找不到」，學生不知道資料是正常清除還是出錯。
  send(res, workspace);
});

router.post("/agent-workspaces/:id/extend", (req, res) => {
  const params = ExtendAgentWorkspaceParams.safeParse(req.params);
  const body = ExtendAgentWorkspaceBody.safeParse(req.body);

  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }
  if (!body.success) {
    res
      .status(400)
      .json({ error: "延長請求格式不正確；每次固定延長 1 小時。" });
    return;
  }

  const workspace = resolveOwned(
    params.data.id,
    req.user!.id,
    req.sessionToken!,
  );
  if (!workspace) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const result = extendWorkspace(workspace.id, body.data.expectedVersion);
  if (!result.ok) {
    if (result.reason === "EXPIRED" || result.reason === "NOT_FOUND") {
      res.status(404).json({ error: EXPIRED });
      return;
    }
    if (result.reason === "EXTENSION_LIMIT") {
      res.status(409).json({
        error:
          "已達單次任務的最長使用時間（8 小時）。請先完成規劃，需要的話重新上傳開始新的任務。",
      });
      return;
    }
    res.status(409).json({ error: CONFLICT });
    return;
  }

  req.log.info(
    { workspaceId: workspace.id, extensionCount: result.workspace.extensionCount },
    "Agent workspace extended",
  );
  send(res, result.workspace, 1);
});

router.post("/agent-workspaces/:id/complete", (req, res) => {
  const params = CompleteAgentWorkspaceParams.safeParse(req.params);
  const body = CompleteAgentWorkspaceBody.safeParse(req.body);

  if (!params.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }
  if (!body.success) {
    res.status(400).json({ error: "完成請求缺少 expectedVersion。" });
    return;
  }

  const workspace = resolveOwned(
    params.data.id,
    req.user!.id,
    req.sessionToken!,
  );
  if (!workspace) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }
  if (!isWorkspaceLive(workspace)) {
    res.status(404).json({ error: EXPIRED });
    return;
  }

  const result = transitionWorkspace(workspace.id, "COMPLETED", {
    expectedVersion: body.data.expectedVersion,
  });
  if (!result.ok) {
    res.status(409).json({ error: CONFLICT });
    return;
  }

  // 狀態與資料必須在同一個動作裡一起結束：先寫狀態再清資料，
  // 中間即使拋錯，清掃也會因為狀態已是 COMPLETED 而不再把摘要交給 LLM。
  clearWorkspaceRecord(workspace.id);
  req.log.info({ workspaceId: workspace.id }, "Agent workspace completed");
  send(res, result.workspace);
});

router.delete("/agent-workspaces/:id", (req, res) => {
  const parsed = CancelAgentWorkspaceParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  const workspace = resolveOwned(
    parsed.data.id,
    req.user!.id,
    req.sessionToken!,
  );
  if (!workspace) {
    res.status(404).json({ error: NOT_FOUND });
    return;
  }

  clearWorkspaceRecord(workspace.id);
  if (isWorkspaceLive(workspace)) {
    transitionWorkspace(workspace.id, "CANCELLED");
  }

  req.log.info({ workspaceId: workspace.id }, "Agent workspace cancelled");
  res.status(204).end();
});

export default router;
