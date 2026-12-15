import { useEffect, useRef, useState } from "react";
import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetAgentDashboardQueryKey,
  getListConversationRunsQueryKey,
  getListConversationsQueryKey,
  getListModelProvidersQueryKey,
  useCreateAgentRun,
  useDecideAgentRun,
  useGetAgentDashboard,
  useGetCurrentUser,
  useListConversationRuns,
  type AgentRun,
  type AgentScenario,
} from "@workspace/api-client-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { ModelPickerBar, useModelPicker } from "@/components/model-picker";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { Icons } from "@/components/icons";
import {
  MASCOT_NAME,
  MascotAvatar,
  PRODUCT_NAME,
  WaveDivider,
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
import { cn } from "@/lib/utils";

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
  const [input, setInput] = useState("");
  const [selectedAreaId, setSelectedAreaId] = useState<string | null>(null);
  const [pendingRequest, setPendingRequest] = useState<string | null>(null);

  const bottomRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // 這個端點已經是由舊到新排序
  const messages = runs ?? [];
  const selectedRun = messages.find((run) => run.id === selectedRunId) ?? null;

  // 切換對話時把工作區收起來，避免殘留上一個對話的附圖
  useEffect(() => {
    setSelectedRunId(null);
    setPanelOpen(false);
  }, [conversationId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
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

  const submit = (scenarioId: string, request: string) => {
    setPendingRequest(request);

    createRun.mutate(
      {
        data: {
          scenarioId,
          request,
          conversationId,
          // null = 讓伺服器用預設；選了就一定用那一家，不會被悄悄換掉
          modelProvider: modelPicker.provider,
        },
      },
      {
        onSuccess: (run) => {
          setPendingRequest(null);
          refresh();
          // 需要附圖時自動縮小對話欄並展開工作區
          if (run.visual) {
            setSelectedRunId(run.id);
            setPanelOpen(true);
          }
        },
        onError: (error) => {
          setPendingRequest(null);
          // 模型不可用（409）與額度用完（429）都在這裡；伺服器的句子比
          // 「請求失敗」有用得多，而且會告訴同學下一步可以做什麼
          toast.error(
            serverMessage(error, "請求失敗，請確認 API 伺服器是否運行中"),
          );
          refresh();
        },
      },
    );
  };

  const submitCustom = () => {
    if (!input.trim()) {
      toast.error("請先輸入請求內容");
      return;
    }
    // 服務領域只做介面引導，不冒充使用者意圖，也不改寫學生輸入。
    submit("custom", input.trim());
    setInput("");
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
    setSelectedRunId(run.id);
    setPanelOpen(true);
  };

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-background">
      {/* ---------------- Header ---------------- */}
      <header className="relative z-20 flex shrink-0 items-center justify-between gap-4 border-b bg-card px-3 py-2.5">
        <div className="flex min-w-0 items-center gap-2">
          <Button
            variant="ghost"
            size="sm"
            className="h-8 shrink-0 gap-1.5 px-2 text-xs"
            onClick={() => navigate("/")}
          >
            <Icons.chevronLeft className="h-4 w-4" />
            <span className="hidden sm:inline">對話列表</span>
          </Button>

          <MascotAvatar className="h-9 w-9 shrink-0" />
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold leading-tight">
              {PRODUCT_NAME} · {MASCOT_NAME}
            </h1>
            <p className="truncate text-[11px] leading-tight text-muted-foreground">
              {user ? user.displayName : "…"}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <WorkspaceTimer />
          <SystemGuideDialog />
          <PlannerEntryButton
            workspaceId={plannerWorkspaceId}
            onOpenStudentRecords={() => setRecordsOpen(true)}
          />
          <StudentRecordsDialog
            open={recordsOpen}
            onOpenChange={setRecordsOpen}
            trigger={null}
          />
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 px-2 text-xs"
            onClick={() => setRecordsOpen(true)}
          >
            <Icons.fileUp className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">我的修課資料</span>
          </Button>

          {selectedRun && !panelOpen && (
            <Button
              variant="outline"
              size="sm"
              className="h-7 gap-1.5 text-xs"
              onClick={() => setPanelOpen(true)}
            >
              <Icons.panelRight className="h-3.5 w-3.5" />
              工作區
            </Button>
          )}
        </div>
        <WaveDivider className="absolute inset-x-0 bottom-0 h-2.5 translate-y-full text-primary" />
      </header>

      {/* ---------------- Body ---------------- */}
      <div className="flex min-h-0 flex-1">
        {/* 對話欄 */}
        <div
          className={cn(
            "flex min-h-0 min-w-0 flex-1 flex-col",
            panelOpen && "hidden lg:flex",
          )}
        >
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div
              className={cn(
                "mx-auto flex w-full flex-col gap-5 px-4 py-6",
                panelOpen ? "max-w-2xl" : "max-w-3xl",
              )}
            >
              {/* 空狀態：服務領域只負責引導，不會替使用者送出固定問題 */}
              {!isLoadingRuns && messages.length === 0 && !pendingRequest && (
                <div className="flex flex-col gap-4 pt-6">
                  <div className="text-center">
                    <MascotAvatar className="mx-auto mb-3 h-16 w-16" />
                    <h2 className="mb-1 text-lg font-semibold">
                      我是{MASCOT_NAME}，今天需要查什麼？
                    </h2>
                    <p className="text-sm text-muted-foreground">
                      選擇服務領域後，請用自己的情況描述問題；卡片不會自動送出
                    </p>
                  </div>

                  <div className="grid gap-2 sm:grid-cols-2">
                    {scenarios.map((scenario) => (
                      <button
                        key={scenario.id}
                        onClick={() => selectArea(scenario)}
                        className={cn(
                          "group flex flex-col gap-1.5 rounded-xl border bg-card p-3 text-left transition-all hover:border-primary/40 hover:shadow-sm",
                          selectedAreaId === scenario.id &&
                            "border-primary bg-primary/5 ring-1 ring-primary/20",
                        )}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="flex min-w-0 items-center gap-1.5 text-sm font-medium leading-tight">
                            {scenario.name}
                          </span>
                          {selectedAreaId === scenario.id && (
                            <Icons.check className="h-4 w-4 text-primary" />
                          )}
                        </div>
                        <p className="line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {scenario.description}
                        </p>
                      </button>
                    ))}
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
                      <div className="rounded-2xl rounded-br-sm bg-primary px-3.5 py-2.5 text-sm leading-relaxed text-primary-foreground">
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
                          })}
                        </span>
                      </div>

                      <div className="rounded-2xl rounded-tl-sm border bg-card px-3.5 py-3">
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
                          onOpenStudentRecords={() => setRecordsOpen(true)}
                          className="mt-3"
                        />

                        {/* 工具列 */}
                        <div className="mt-3 flex flex-wrap items-center gap-2 border-t pt-2.5">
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
                      <div className="rounded-2xl rounded-br-sm bg-primary px-3.5 py-2.5 text-sm leading-relaxed text-primary-foreground opacity-70">
                        {pendingRequest}
                      </div>
                      <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted">
                        <Icons.user className="h-3.5 w-3.5" />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <MascotAvatar className="h-8 w-8 shrink-0" />
                    <div className="flex items-center gap-2 rounded-2xl rounded-tl-sm border bg-card px-3.5 py-2.5">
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
          <div className="shrink-0 border-t bg-card px-4 py-3">
            <div
              className={cn(
                "mx-auto w-full",
                panelOpen ? "max-w-2xl" : "max-w-3xl",
              )}
            >
              <ModelPickerBar
                picker={modelPicker}
                disabled={createRun.isPending}
              />

              {/* 服務領域只切換輸入提示，不會送出預設使用者敘述 */}
              {messages.length > 0 && (
                <div className="mb-2 flex flex-wrap gap-1.5">
                  {scenarios.map((scenario) => (
                    <button
                      key={scenario.id}
                      onClick={() => selectArea(scenario)}
                      className={cn(
                        "rounded-full border bg-card px-2.5 py-1 text-[11px] text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground",
                        selectedAreaId === scenario.id &&
                          "border-primary bg-primary/5 text-primary",
                      )}
                    >
                      {scenario.name}
                    </button>
                  ))}
                </div>
              )}

              <div className="flex items-end gap-2">
                <Textarea
                  ref={inputRef}
                  value={input}
                  onChange={(event) => setInput(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      submitCustom();
                    }
                  }}
                  placeholder={
                    selectedArea
                      ? `請描述你在「${selectedArea.name}」遇到的情況…（Enter 送出）`
                      : "輸入你的校務問題…（Enter 送出，Shift+Enter 換行）"
                  }
                  className="max-h-32 min-h-[44px] flex-1 resize-none text-sm"
                />
                <Button
                  size="icon"
                  className="h-11 w-11 shrink-0"
                  onClick={submitCustom}
                  disabled={createRun.isPending}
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
        {panelOpen && selectedRun && (
          <div className="fixed inset-0 z-30 lg:static lg:z-auto lg:w-[440px] lg:shrink-0 xl:w-[500px]">
            <WorkspacePanel
              run={selectedRun}
              onClose={() => setPanelOpen(false)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
