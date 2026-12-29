import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAgentDashboardQueryKey,
  getListConversationRunsQueryKey,
  getListConversationsQueryKey,
  getListModelProvidersQueryKey,
  useCreateAgentRun,
  useCreateConversation,
  useDecideAgentRun,
  useGetAgentDashboard,
  useGetCurrentUser,
  useListConversationRuns,
  useListConversations,
  type AgentRun,
  type AgentScenario,
} from "@workspace/api-client-react";
import { formatDistanceToNow } from "date-fns";
import { zhTW } from "date-fns/locale";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ModelPickerBar, useModelPicker } from "@/components/model-picker";
import { LanguageSwitch } from "@/components/language-switch";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Icons } from "@/components/icons";
import {
  MASCOT_NAME,
  MascotAvatar,
  PRODUCT_NAME,
} from "@/components/mascot";
import { WorkspacePanel } from "@/components/workspace-panel";
import { StudentRecordsDialog } from "@/components/student-records-dialog";
import {
  PlanActions,
  PlannerEntryButton,
} from "@/components/planner/plan-actions";
import { useAgentWorkspace } from "@/hooks/use-agent-workspace";
import { SystemGuideDialog } from "@/components/system-guide-dialog";
import { WorkspaceTimer } from "@/components/workspace-timer";
import { readChatDraft, saveChatDraft } from "@/lib/chat-draft";
import { cn } from "@/lib/utils";

const SCENARIO_ICONS: Record<string, typeof Icons.listChecks> = {
  "course-advice": Icons.graduationCap,
  "qa-grounded": Icons.searchCode,
  "add-course-flow": Icons.calendar,
  "credit-transfer-miss": Icons.listChecks,
  "office-routing": Icons.userCheck,
  "robot-dispatch": Icons.bot,
};

/**
 * 單一對話的聊天畫面。
 *
 * 版面是雙欄：左邊對話，右邊工作區。
 * Agent 回答若附有流程圖或簡報，送出成功時自動把對話欄縮窄並展開右欄
 * （手機寬度改為全螢幕覆蓋，因為並排放不下）。
 */

// ---------------------------------------------------------------------------
// 回答本文：answer 用空行分段、數字或 - 開頭視為清單
// ---------------------------------------------------------------------------

function AnswerText({ text }: { text: string }) {
  const blocks = text.split(/\n{2,}/).filter((block) => block.trim() !== "");

  return (
    <div className="flex flex-col gap-2.5">
      {blocks.map((block, index) => {
        const lines = block.split("\n").filter((line) => line.trim() !== "");
        const ordered =
          lines.length > 0 &&
          lines.every((line) => /^\d+\.\s/.test(line.trim()));
        const bulleted =
          lines.length > 0 &&
          lines.every((line) => /^[-•]\s/.test(line.trim()));

        if (ordered) {
          return (
            <ol key={index} className="flex flex-col gap-1.5">
              {lines.map((line, i) => (
                <li key={i} className="flex gap-2">
                  <span className="mt-0.5 flex h-[18px] w-[18px] shrink-0 items-center justify-center rounded bg-primary/10 text-[10px] font-bold tabular-nums text-primary">
                    {i + 1}
                  </span>
                  <span className="text-sm leading-relaxed">
                    {line.trim().replace(/^\d+\.\s*/, "")}
                  </span>
                </li>
              ))}
            </ol>
          );
        }

        if (bulleted) {
          return (
            <ul key={index} className="flex flex-col gap-1.5">
              {lines.map((line, i) => (
                <li key={i} className="flex gap-2">
                  <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-muted-foreground" />
                  <span className="text-sm leading-relaxed">
                    {line.trim().replace(/^[-•]\s*/, "")}
                  </span>
                </li>
              ))}
            </ul>
          );
        }

        return (
          <p key={index} className="text-sm leading-relaxed">
            {block}
          </p>
        );
      })}
    </div>
  );
}

// ---------------------------------------------------------------------------
// 小元件
// ---------------------------------------------------------------------------

function RiskBadge({ risk }: { risk: string }) {
  const styles: Record<string, string> = {
    L0: "text-muted-foreground bg-muted border-border",
    L1: "text-blue-700 bg-blue-50 border-blue-200 dark:text-blue-300 dark:bg-blue-950 dark:border-blue-900",
    L2: "text-amber-700 bg-amber-50 border-amber-200 font-semibold dark:text-amber-300 dark:bg-amber-950 dark:border-amber-900",
  };
  const labels: Record<string, string> = {
    L0: "L0 唯讀",
    L1: "L1 低風險",
    L2: "L2 高風險",
  };

  return (
    <Badge variant="outline" className={cn("text-[10px]", styles[risk])}>
      {labels[risk] ?? risk}
    </Badge>
  );
}

function StateBadge({ state }: { state: string }) {
  const done =
    "text-emerald-700 bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-950";
  const map: Record<
    string,
    { label: string; className: string; icon: React.ReactNode }
  > = {
    ANSWERED: {
      label: "已回答",
      className: done,
      icon: <Icons.checkCircle className="h-3 w-3" />,
    },
    DELIVERED: {
      label: "已送達",
      className: done,
      icon: <Icons.checkCircle className="h-3 w-3" />,
    },
    COMPLETED: {
      label: "已完成",
      className: done,
      icon: <Icons.checkCircle className="h-3 w-3" />,
    },
    UNGROUNDED: {
      label: "無規章依據（LLM）",
      className:
        "text-orange-700 bg-orange-50 ring-1 ring-orange-200 dark:text-orange-300 dark:bg-orange-950 dark:ring-orange-900",
      icon: <Icons.alert className="h-3 w-3" />,
    },
    // 與 UNGROUNDED 分開：這是校務問題，只是 RAG 沒有可引用的條文。
    // 同樣沒有依據，但誤信的代價高得多，所以用更強的顏色。
    UNVERIFIED: {
      label: "未經 RAG 確認（LLM）",
      className:
        "text-rose-700 bg-rose-50 ring-1 ring-rose-200 dark:text-rose-300 dark:bg-rose-950 dark:ring-rose-900",
      icon: <Icons.alert className="h-3 w-3" />,
    },
    IN_TRANSIT: {
      label: "配送中",
      className: "text-blue-700 bg-blue-50 dark:text-blue-300 dark:bg-blue-950",
      icon: <Icons.bot className="h-3 w-3" />,
    },
    AWAITING_APPROVAL: {
      label: "待人工確認",
      className:
        "text-amber-700 bg-amber-50 dark:text-amber-300 dark:bg-amber-950",
      icon: <Icons.shieldQuestion className="h-3 w-3" />,
    },
    QUERY_FAILED: {
      label: "查詢暫時失敗",
      className: "text-orange-700 bg-orange-50 dark:text-orange-300 dark:bg-orange-950",
      icon: <Icons.alert className="h-3 w-3" />,
    },
    BLOCKED: {
      label: "已阻擋",
      className: "text-red-700 bg-red-50 dark:text-red-300 dark:bg-red-950",
      icon: <Icons.shieldAlert className="h-3 w-3" />,
    },
    ABORTED: {
      label: "已中止",
      className: "text-muted-foreground bg-muted",
      icon: <Icons.x className="h-3 w-3" />,
    },
  };

  const entry = map[state] ?? {
    label: state,
    className: "text-muted-foreground bg-muted",
    icon: <Icons.clock className="h-3 w-3" />,
  };

  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium",
        entry.className,
      )}
    >
      {entry.icon}
      {entry.label}
    </span>
  );
}

// ---------------------------------------------------------------------------
// 主頁面
// ---------------------------------------------------------------------------

/**
 * 伺服器對「選的模型不能用」與「付費額度用完」回的是可以直接顯示的句子。
 * 用一句泛用的「請求失敗」蓋掉它，等於把唯一有用的資訊丟掉。
 */
function serverMessage(error: unknown, fallback: string): string {
  const data = (error as { data?: unknown } | null)?.data;
  const message =
    data && typeof data === "object"
      ? (data as { error?: unknown }).error
      : null;
  return typeof message === "string" && message.trim() ? message : fallback;
}

export default function Chat({ conversationId }: { conversationId: string }) {
  return <ConversationChat key={conversationId} conversationId={conversationId} />;
}

function ConversationChat({ conversationId }: { conversationId: string }) {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();

  const { data: user } = useGetCurrentUser();
  const { data: dashboard } = useGetAgentDashboard();
  const {
    data: runs,
    isLoading: isLoadingRuns,
    isError: isErrorRuns,
  } = useListConversationRuns(conversationId, {
    query: {
      queryKey: getListConversationRunsQueryKey(conversationId),
      refetchInterval: 4000,
    },
  });

  const createRun = useCreateAgentRun();
  const createConversation = useCreateConversation();
  const { data: conversations } = useListConversations();
  const currentTitle = conversations?.find((item) => item.id === conversationId)?.title || "新對話";
  const recentConversations = [...(conversations ?? [])]
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, 8);
  const decideRun = useDecideAgentRun();
  const modelPicker = useModelPicker();

  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const [recordsOpen, setRecordsOpen] = useState(false);

  // 排課入口需要知道「現在有沒有已確認的摘要」。這個 hook 已經在
  // WorkspaceTimer 用了，資料來自同一組查詢，不會多打請求。
  const { workspace: plannerWorkspace, live: plannerLive } = useAgentWorkspace();
  const plannerWorkspaceId = plannerLive
    ? (plannerWorkspace?.workspaceId ?? null)
    : null;
  const [input, setInput] = useState(() => readChatDraft(conversationId));
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [pendingRequest, setPendingRequest] = useState<string | null>(null);
  const [areasExpanded, setAreasExpanded] = useState(false);

  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const sending = useRef(false);
  const recordsTrigger = useRef<HTMLElement | null>(null);
  const panelTrigger = useRef<HTMLElement | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // 這個端點已經是由舊到新排序
  const messages = runs ?? [];
  const selectedRun = messages.find((run) => run.id === selectedRunId) ?? null;
  const panelVisible = panelOpen && selectedRun !== null;

  useEffect(() => {
    if (panelVisible && window.matchMedia("(max-width: 1023px)").matches) panelRef.current?.focus();
  }, [panelVisible]);

  useEffect(() => {
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    bottomRef.current?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "end" });
  }, [messages.length, pendingRequest]);

  // 對話不存在或不屬於自己 → 回列表
  useEffect(() => {
    if (isErrorRuns) {
      toast.error("找不到此對話");
      navigate("/");
    }
  }, [isErrorRuns, navigate]);

  const refresh = () => {
    queryClient.invalidateQueries({
      queryKey: getListConversationRunsQueryKey(conversationId),
    });
    queryClient.invalidateQueries({ queryKey: getGetAgentDashboardQueryKey() });
    queryClient.invalidateQueries({ queryKey: getListConversationsQueryKey() });
    // 付費模型的剩餘次數會因為這一次提問而變動
    queryClient.invalidateQueries({ queryKey: getListModelProvidersQueryKey() });
  };

  const updateInput = (text: string) => {
    saveChatDraft(conversationId, text);
    setInput(text);
  };

  const submitRequest = async (submittedInput: string, fromComposer: boolean, scenarioId = fromComposer ? "custom" : "follow-up-query") => {
    if (sending.current || createRun.isPending || createConversation.isPending) return;
    const request = submittedInput.trim();
    if (!request) {
      toast.error("請先輸入請求內容");
      return;
    }

    sending.current = true;
    setPendingRequest(request);
    if (fromComposer) updateInput("");
    inputRef.current?.focus();

    try {
      const run = await createRun.mutateAsync({
        data: {
          // 服務領域只做介面引導，不改寫學生輸入。
          scenarioId,
          request,
          conversationId,
          // null = 讓伺服器用預設；選了就一定用那一家，不會被悄悄換掉
          modelProvider: modelPicker.provider,
        },
      });
      if (run.visual) {
        setSelectedRunId(run.id);

        // 引用來源一律不主動彈出，不分螢幕寬度。
        // 不是每個同學都在意出處，把側欄推到他面前只是擋路；要看的人有
        // 回答下方那顆「查看 N 筆引用來源」。有依據的問答一定帶這張 slide
        // （agent-engine-live.ts 的 lookup_qa 分支），所以不擋的話等於每問
        // 一題都彈一次。
        //
        // 其他 visual 仍然自動展開，因為它們不是出處：
        //   BLOCKED / AWAITING_APPROVAL / UNGROUNDED 的 slide 是「這個回答
        //   有問題」的警示，不該等使用者自己去點；flow 與 metrics 則是回答
        //   的另一種檢視，不展開就看不到。
        const sourcesOnly =
          run.visual.kind === "slide" && run.state === "ANSWERED";

        // 窄螢幕的工作區是 `fixed inset-0` 的全螢幕覆蓋（見本檔最下方），
        // 自動展開會蓋掉學生剛拿到的回答 —— 他得先按關閉才讀得到。
        const sideBySide = window.matchMedia("(min-width: 1024px)").matches;

        if (!sourcesOnly && sideBySide) setPanelOpen(true);
      }
    } catch (error) {
      // 送出失敗時恢復原問題，但保留等待期間已輸入的新草稿。
      if (fromComposer && !readChatDraft(conversationId)) updateInput(submittedInput);
      toast.error(serverMessage(error, "請求失敗，請確認 API 伺服器是否運行中"));
    } finally {
      sending.current = false;
      setPendingRequest(null);
      refresh();
    }
  };

  const submitCustom = () => void submitRequest(input, true);

  const navigationBusy = createRun.isPending || createConversation.isPending;
  const startNewConversation = () => {
    if (navigationBusy) return;
    createConversation.mutate({ data: {} }, {
      onSuccess: (conversation) => {
        void queryClient.invalidateQueries({ queryKey: getListConversationsQueryKey() });
        navigate(`/c/${conversation.id}`);
      },
      onError: () => toast.error("無法建立對話"),
    });
  };

  const copyAnswer = async (run: AgentRun) => {
    try {
      await navigator.clipboard.writeText(run.answer || run.outcome || "");
      toast.success("已複製回答");
    } catch {
      toast.error("無法複製，請手動選取回答文字");
    }
  };

  const decide = (runId: string, decision: "APPROVE" | "DENY") => {
    decideRun.mutate(
      { id: runId, data: { decision } },
      {
        onSuccess: () => {
          toast.success(
            decision === "APPROVE"
              ? "已核可，受控動作完成"
              : "已拒絕，任務安全中止",
          );
          refresh();
        },
        onError: () => toast.error("送出決定失敗"),
      },
    );
  };

  const scenarios: AgentScenario[] = dashboard?.scenarios ?? [];
  const selectedArea =
    scenarios.find((scenario) => scenario.id === selectedAreaId) ?? null;

  const selectArea = (scenario: AgentScenario) => {
    setSelectedAreaId(scenario.id);
    requestAnimationFrame(() => inputRef.current?.focus());
  };

  const openPanel = (run: AgentRun) => {
    panelTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSelectedRunId(run.id);
    setPanelOpen(true);
  };

  const closePanel = () => {
    setPanelOpen(false);
    requestAnimationFrame(() => {
      if (panelTrigger.current?.isConnected) panelTrigger.current.focus();
      else inputRef.current?.focus();
      panelTrigger.current = null;
    });
  };

  const openRecords = () => {
    recordsTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRecordsOpen(true);
  };

  return (
    <div className="cf-inner cf-chat flex flex-col overflow-hidden">
      {/* ---------------- Header ---------------- */}
      <header className="cf-chat-header relative z-20 flex shrink-0 flex-wrap items-center justify-between border-b bg-card">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="cf-chat-back h-8 shrink-0 gap-1.5 px-2 text-xs"
            onClick={() => navigate("/")}
            aria-label="對話列表"
          >
            <Icons.chevronLeft className="h-4 w-4" />
            <span className="hidden sm:inline">對話列表</span>
          </Button>

          <MascotAvatar className="cf-inner-logo h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <h1 className="truncate text-base font-bold leading-tight">
              {PRODUCT_NAME} · {MASCOT_NAME}
            </h1>
            <p className="truncate text-[11px] leading-tight text-muted-foreground">
              {currentTitle} · {user?.displayName ?? "…"}
            </p>
          </div>
        </div>

        <div className="cf-chat-header-actions flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={startNewConversation} disabled={navigationBusy}>
            <Icons.plus aria-hidden="true" className="h-4 w-4" /> 新對話
          </Button>
          {recentConversations.some((item) => item.id !== conversationId) && (
            <select
              aria-label="切換最近對話"
              className={cn("cf-inner-input max-w-36 px-2 text-xs", !panelVisible && "xl:hidden")}
              value=""
              disabled={navigationBusy}
              onChange={(event) => {
                if (event.target.value) navigate(`/c/${event.target.value}`);
              }}
            >
              <option value="">最近對話</option>
              {recentConversations.filter((item) => item.id !== conversationId).map((item) => (
                <option key={item.id} value={item.id}>{item.title || "新對話"}</option>
              ))}
            </select>
          )}
          <WorkspaceTimer className="cf-inner-timer" />
          <SystemGuideDialog />
          <PlannerEntryButton
            workspaceId={plannerWorkspaceId}
            onOpenStudentRecords={openRecords}
          />
          <StudentRecordsDialog
            open={recordsOpen}
            onOpenChange={setRecordsOpen}
            onCloseAutoFocus={(event) => {
              if (recordsTrigger.current?.isConnected) {
                event.preventDefault();
                recordsTrigger.current.focus();
              }
            }}
            trigger={null}
          />
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2 text-xs"
            onClick={openRecords}
            aria-label="我的修課資料"
          >
            <Icons.fileUp className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">我的修課資料</span>
          </Button>

          {selectedRun && !panelOpen && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 text-xs"
              onClick={() => openPanel(selectedRun)}
            >
              <Icons.panelRight className="h-3.5 w-3.5" />
              工作區
            </Button>
          )}
        </div>
      </header>

      {/* ---------------- Body ---------------- */}
      <div className="flex min-h-0 flex-1">
        {!panelVisible && recentConversations.length > 0 && (
          <nav aria-label="最近對話" className="hidden w-56 shrink-0 flex-col gap-2 overflow-y-auto border-r bg-card p-3 xl:flex">
            <h2 className="cf-inner-section-title px-2">最近對話</h2>
            {recentConversations.map((item) => (
              <Button
                key={item.id}
                variant={item.id === conversationId ? "secondary" : "ghost"}
                aria-current={item.id === conversationId ? "page" : undefined}
                disabled={navigationBusy || item.id === conversationId}
                className="min-h-10 w-full justify-start gap-2 text-start"
                onClick={() => navigate(`/c/${item.id}`)}
              >
                <Icons.brain aria-hidden="true" className="h-4 w-4 shrink-0" />
                <span className="truncate">{item.title || "新對話"}</span>
              </Button>
            ))}
          </nav>
        )}
        {/* 對話欄 */}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            panelVisible && "hidden lg:flex",
          )}
        >
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div
              className={cn(
                "mx-auto flex w-full flex-col gap-6 px-4 py-6 md:px-6",
                panelVisible ? "max-w-2xl" : "max-w-3xl",
              )}
            >
              {/* 空狀態：服務領域只負責引導，不會替使用者送出固定問題 */}
              {!isLoadingRuns && messages.length === 0 && !pendingRequest && (
                <div className="flex flex-col gap-4 pt-2 sm:pt-6">
                  <div className="text-center">
                    <MascotAvatar className="cf-inner-logo mx-auto mb-4 h-14 w-14" />
                    <h2 className="cf-inner-heading mb-2">
                      我是{MASCOT_NAME}，今天需要查什麼？
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      選擇服務領域後，請用自己的情況描述問題；卡片不會自動送出
                    </p>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    {scenarios.map((scenario) => {
                      const Icon = SCENARIO_ICONS[scenario.id] ?? Icons.listChecks;
                      return (
                        <button
                          key={scenario.id}
                          onClick={() => selectArea(scenario)}
                          aria-pressed={selectedAreaId === scenario.id}
                          className="cf-inner-card cf-chat-area flex items-start gap-3 text-start transition-colors"
                        >
                          <span className="cf-inner-icon">
                            <Icon aria-hidden="true" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-start justify-between gap-2 text-sm font-bold leading-tight">
                              <span>{scenario.name}</span>
                              {selectedAreaId === scenario.id && (
                                <Icons.check aria-hidden="true" className="h-4 w-4 shrink-0" />
                              )}
                            </span>
                            <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                              {scenario.description}
                            </span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {isLoadingRuns && (
                <div className="flex flex-col gap-4">
                  {[1, 2, 3].map((i) => (
                    <Skeleton key={i} className="h-20 w-full rounded-xl" />
                  ))}
                </div>
              )}

              {/* 對話訊息 */}
              {messages.map((run) => (
                <div key={run.id} className="flex flex-col gap-3">
                  {/* 使用者 */}
                  <div className="flex justify-end">
                    <div className="flex max-w-[85%] items-start gap-2">
                      <div className="cf-chat-request bg-primary px-4 py-3 text-sm leading-relaxed text-primary-foreground">
                        {run.request}
                      </div>
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted">
                        <Icons.user className="h-3.5 w-3.5" />
                      </div>
                    </div>
                  </div>

                  {/* Agent */}
                  <div className="flex items-start gap-2">
                    <MascotAvatar className="mt-0.5 h-8 w-8 shrink-0" />

                    <div className="min-w-0 flex-1">
                      <div className="mb-1.5 flex flex-wrap items-center gap-2">
                        <StateBadge state={run.state} />
                        <RiskBadge risk={run.risk} />
                        <span className="text-[10px] text-muted-foreground">
                          {formatDistanceToNow(new Date(run.createdAt), {
                            addSuffix: true,
                            locale: zhTW,
                          })}
                        </span>
                      </div>

                      <div className="cf-inner-card cf-chat-answer p-4">
                        {run.answer ? (
                          <AnswerText text={run.answer} />
                        ) : (
                          <p className="text-sm leading-relaxed">
                            {run.outcome}
                          </p>
                        )}

                        {/*
                          下一步按鈕放在回答正下方，不只放在右邊的工作區 ——
                          工作區在手機上是蓋住整個畫面的，預設也不展開，
                          放在那裡等於還是要使用者自己找。
                        */}
                        <PlanActions
                          actions={run.visual?.actions}
                          onOpenStudentRecords={openRecords}
                          className="mt-3"
                        />
                        {run.state === "QUERY_FAILED" && (
                          <Button
                            className="mt-3"
                            size="sm"
                            variant="outline"
                            disabled={navigationBusy || !!pendingRequest}
                            onClick={() => void submitRequest(run.request, false, run.scenarioId)}
                          >
                            重試查詢
                          </Button>
                        )}
                        {run.visual?.followUps?.length ? (
                          <div className="mt-3 flex flex-wrap gap-2" aria-label="後續查詢建議">
                            {run.visual.followUps.map((item) => (
                              <Button
                                key={item.request}
                                size="sm"
                                variant="outline"
                                disabled={navigationBusy || !!pendingRequest}
                                onClick={() => void submitRequest(item.request, false)}
                              >
                                {item.label}
                              </Button>
                            ))}
                          </div>
                        ) : null}

                        {/* 工具列 */}
                        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-2.5">
                          <Button variant="outline" size="sm" onClick={() => void copyAnswer(run)} disabled={!run.answer && !run.outcome}>
                            複製回答
                          </Button>
                          <Button
                            variant="secondary"
                            size="sm"
                            className="h-7 gap-1.5 text-xs"
                            onClick={() => openPanel(run)}
                          >
                            {run.visual ? (
                              <>
                                <Icons.panelRight className="h-3.5 w-3.5" />
                                {run.visual.kind === "flow"
                                  ? "開啟流程圖"
                                  : run.visual.kind === "metrics"
                                    ? "開啟數據面板"
                                    : run.visual.kind === "delivery"
                                      ? "開啟配送進度"
                                      : run.visual.sources?.length
                                        ? `查看 ${run.visual.sources.length} 筆引用來源`
                                        : "開啟重點說明"}
                              </>
                            ) : (
                              <>
                                <Icons.searchCode className="h-3.5 w-3.5" />
                                檢視執行軌跡
                              </>
                            )}
                          </Button>
                          <span className="text-[10px] text-muted-foreground">
                            {run.trace.length} 個軌跡事件
                          </span>
                        </div>

                        {/* 人工確認閘 */}
                        {run.state === "AWAITING_APPROVAL" && (
                          <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/30">
                            <div className="mb-2.5 flex items-start gap-2">
                              <Icons.shieldQuestion className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                              <div>
                                <p className="text-sm font-medium text-amber-900 dark:text-amber-200">
                                  此動作需要你的確認
                                </p>
                                <p className="text-xs leading-relaxed text-amber-800/80 dark:text-amber-300/80">
                                  {run.outcome}
                                </p>
                              </div>
                            </div>
                            <div className="flex gap-2">
                              <Button
                                size="sm"
                                className="h-7 flex-1 bg-amber-600 text-xs text-white hover:bg-amber-700"
                                onClick={() => decide(run.id, "APPROVE")}
                                disabled={decideRun.isPending}
                              >
                                核可
                              </Button>
                              <Button
                                size="sm"
                                variant="outline"
                                className="h-7 flex-1 border-amber-300 text-xs hover:bg-amber-100 dark:border-amber-800 dark:hover:bg-amber-900/40"
                                onClick={() => decide(run.id, "DENY")}
                                disabled={decideRun.isPending}
                              >
                                拒絕
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              ))}

              {/* 送出中 */}
              {pendingRequest && (
                <div className="flex flex-col gap-3">
                  <div className="flex justify-end">
                    <div className="flex max-w-[85%] items-start gap-2">
                      <div className="cf-chat-request bg-primary px-4 py-3 text-sm leading-relaxed text-primary-foreground opacity-70">
                        {pendingRequest}
                      </div>
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted">
                        <Icons.user className="h-3.5 w-3.5" />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <MascotAvatar className="h-8 w-8 shrink-0" />
                    <div className="cf-inner-card cf-chat-answer flex items-center gap-2 px-4 py-3">
                      <Icons.activity className="h-3.5 w-3.5 animate-pulse text-blue-500" />
                      <span className="text-xs text-muted-foreground">
                        規劃中，尚未執行任何外部動作…
                      </span>
                    </div>
                  </div>
                </div>
              )}

              <div ref={bottomRef} />
            </div>
          </div>

          {/* ---------------- 輸入列 ---------------- */}
          <div className="cf-chat-composer shrink-0 border-t bg-card px-4 py-3">
            <div
              className={cn(
                "mx-auto w-full",
                panelVisible ? "max-w-2xl" : "max-w-3xl",
              )}
            >
              <div className="mb-2 flex items-center justify-between gap-2">
                <ModelPickerBar
                  picker={modelPicker}
                  disabled={createRun.isPending}
                />
                {/* 換的是回答語言，介面固定中文 —— 見 language-switch.tsx 開頭 */}
                <div className="flex items-center gap-1.5">
                  <span className="text-muted-foreground text-xs whitespace-nowrap">回答語言</span>
                  <LanguageSwitch />
                </div>
              </div>

              {/* 服務領域只切換輸入提示，不會送出預設使用者敘述 */}
              {messages.length > 0 && scenarios.length > 0 && (
                <div className="mb-2">
                  <Button variant="ghost" size="sm" aria-expanded={areasExpanded} aria-controls="chat-service-areas" onClick={() => setAreasExpanded(!areasExpanded)}>
                    {areasExpanded ? "收合服務領域" : "選擇服務領域"}
                    <Icons.chevronDown aria-hidden="true" className={cn("h-4 w-4", areasExpanded && "rotate-180")} />
                  </Button>
                  <div id="chat-service-areas" hidden={!areasExpanded}>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      {scenarios.map((scenario) => (
                        <button
                          key={scenario.id}
                          type="button"
                          onClick={() => selectArea(scenario)}
                          aria-pressed={selectedAreaId === scenario.id}
                          className="cf-inner-chip rounded-full border bg-card px-3 text-xs text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
                        >
                          {scenario.name}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-end gap-2">
                <Textarea
                  ref={inputRef}
                  value={input}
                  onChange={(event) => updateInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
                      event.preventDefault();
                      if (input.trim()) submitCustom();
                    }
                  }}
                  placeholder={
                    selectedArea
                      ? `請描述你在「${selectedArea.name}」遇到的情況…（Enter 送出）`
                      : "輸入你的校務問題…（Enter 送出，Shift+Enter 換行）"
                  }
                  aria-label="校務問題"
                  className="cf-inner-input max-h-32 min-w-0 flex-1 resize-none text-sm"
                />
                <Button
                  size="icon"
                  className="cf-chat-send h-11 w-11 shrink-0"
                  onClick={submitCustom}
                  disabled={navigationBusy || !!pendingRequest || !input.trim()}
                  aria-label="送出"
                >
                  <Icons.send className="h-4 w-4" />
                </Button>
              </div>

              <p className="mt-1.5 text-[11px] text-muted-foreground">
                {selectedArea
                  ? `目前領域：${selectedArea.name}。系統只會送出你親自輸入的內容。`
                  : "若要依個人紀錄安排課程，請先使用上方「我的修課資料」。"}
              </p>
            </div>
          </div>
        </div>

        {/* 工作區：手機覆蓋全螢幕，桌面並排 */}
        {panelVisible && (
          <div ref={panelRef} tabIndex={-1} className="fixed inset-0 z-30 lg:static lg:z-auto lg:w-[440px] lg:shrink-0 xl:w-[500px]" onKeyDown={(event) => {
            if (event.key === "Escape") closePanel();
          }}>
            <WorkspacePanel
              run={selectedRun}
              onClose={closePanel}
            />
          </div>
        )}
      </div>
    </div>
  );
}
