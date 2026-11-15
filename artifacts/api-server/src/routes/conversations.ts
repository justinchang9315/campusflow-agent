import { Router, type IRouter } from "express";
import {
  CreateConversationBody,
  CreateConversationResponse,
  DeleteConversationParams,
  ListConversationRunsParams,
  ListConversationRunsResponse,
  ListConversationsResponse,
} from "@workspace/api-zod";
import {
  createConversation,
  deleteConversation,
  findConversation,
  listConversationRuns,
  listConversations,
} from "../lib/conversations";
import { requireAuth } from "../middlewares/require-auth";

const router: IRouter = Router();

router.use("/conversations", requireAuth);

router.get("/conversations", (req, res) => {
  res.json(ListConversationsResponse.parse(listConversations(req.user!.id)));
});

router.post("/conversations", (req, res) => {
  const parsed = CreateConversationBody.safeParse(req.body ?? {});
  if (!parsed.success) {
    res.status(400).json({ error: "標題最長 80 字" });
    return;
  }

  const conversation = createConversation(req.user!.id, parsed.data.title ?? null);
  req.log.info({ conversationId: conversation.id }, "Conversation created");
  res.status(201).json(CreateConversationResponse.parse(conversation));
});

router.get("/conversations/:id/runs", (req, res) => {
  const parsed = ListConversationRunsParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid conversation id" });
    return;
  }

  // 不屬於自己的對話回 404，不回 403 —— 否則錯誤碼就能用來列舉別人的對話
  if (!findConversation(req.user!.id, parsed.data.id)) {
    res.status(404).json({ error: "找不到此對話" });
    return;
  }

  res.json(ListConversationRunsResponse.parse(listConversationRuns(parsed.data.id)));
});

router.delete("/conversations/:id", (req, res) => {
  const parsed = DeleteConversationParams.safeParse(req.params);
  if (!parsed.success) {
    res.status(400).json({ error: "Invalid conversation id" });
    return;
  }

  if (!deleteConversation(req.user!.id, parsed.data.id)) {
    res.status(404).json({ error: "找不到此對話" });
    return;
  }

  req.log.info({ conversationId: parsed.data.id }, "Conversation deleted");
  res.status(204).end();
});

export default router;
