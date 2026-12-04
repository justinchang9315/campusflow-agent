import { useLocation } from "wouter";
import { useQueryClient } from "@tanstack/react-query";
import {
  getGetCurrentUserQueryKey,
  getListConversationsQueryKey,
  useCreateConversation,
  useDeleteConversation,
  useGetCurrentUser,
  useListConversations,
  useLogout,
} from "@workspace/api-client-react";
import { formatDistanceToNow } from "date-fns";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Icons } from "@/components/icons";
import {
  MASCOT_NAME,
  MascotAvatar,
  PRODUCT_NAME,
  WaveDivider,
} from "@/components/mascot";
import { StudentRecordsDialog } from "@/components/student-records-dialog";
import { SystemGuideDialog } from "@/components/system-guide-dialog";
import { WorkspaceTimer } from "@/components/workspace-timer";

/**
 * 登入後的對話選擇畫面：開新對話，或接續先前的對話。
 *
 * 刻意做成獨立整頁而不是側邊欄 —— 右邊已經有工作區面板了，
 * 再加第三欄在筆電寬度會擠，整頁切換也比側欄清楚。
 */
export default function Conversations() {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();

  const { data: user } = useGetCurrentUser();
  const { data: conversations, isLoading } = useListConversations();

  const createConversation = useCreateConversation();
  const deleteConversation = useDeleteConversation();
  const logout = useLogout();

  const startNew = () => {
    createConversation.mutate(
      { data: {} },
      {
        onSuccess: (conversation) => {
          queryClient.invalidateQueries({
            queryKey: getListConversationsQueryKey(),
          });
          navigate(`/c/${conversation.id}`);
        },
        onError: () => toast.error("無法建立對話"),
      },
    );
  };

  const remove = (id: string) => {
    deleteConversation.mutate(
      { id },
      {
        onSuccess: () => {
          toast.success("對話已刪除");
          queryClient.invalidateQueries({
            queryKey: getListConversationsQueryKey(),
          });
        },
        onError: () => toast.error("刪除失敗"),
      },
    );
  };

  const signOut = () => {
    logout.mutate(undefined, {
      onSuccess: () => {
        queryClient.clear();
        queryClient.invalidateQueries({
          queryKey: getGetCurrentUserQueryKey(),
        });
        navigate("/login");
      },
    });
  };

  return (
    <div className="min-h-screen bg-background">
      <header className="border-b bg-card">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-4 px-4 py-3">
          <div className="flex min-w-0 items-center gap-2.5">
            <MascotAvatar className="h-9 w-9 shrink-0" />
            <div className="min-w-0">
              <h1 className="truncate text-sm font-semibold leading-tight">
                {PRODUCT_NAME} · {MASCOT_NAME}
              </h1>
              <p className="truncate text-[11px] leading-tight text-muted-foreground">
                {user ? `${user.displayName}（${user.username}）` : "…"}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <WorkspaceTimer />
            <SystemGuideDialog />
            <Button
              variant="ghost"
              size="sm"
              className="h-7 shrink-0 text-xs text-muted-foreground"
              onClick={signOut}
              disabled={logout.isPending}
            >
              登出
            </Button>
          </div>
        </div>
        <WaveDivider className="h-3 text-primary" />
      </header>

      <main className="mx-auto flex max-w-3xl flex-col gap-5 px-4 py-8">
        {/* 封閉試用期間必須明示身分：不是校方系統，也沒有連接任何校務 API。 */}
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs leading-relaxed text-amber-900 dark:border-amber-900 dark:bg-amber-950 dark:text-amber-200">
          <span className="font-semibold">封閉試用版 · 非校方正式系統</span>
          <span className="mt-0.5 block">
            這是學生自行開發的測試系統，未連接 Portal、選課系統或任何校務 API，
            回答屬於依公開資料整理的非官方內容，不能作為正式答覆。重要事項請向系辦或教務處確認。
          </span>
        </div>

        <div>
          <h2 className="text-lg font-semibold tracking-tight">你的對話</h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            接續先前的對話，或開一個新的
          </p>
        </div>

        <StudentRecordsDialog
          trigger={
            <button className="group flex items-center gap-3 rounded-xl border border-primary/25 bg-primary/5 p-4 text-left transition-all hover:border-primary/50 hover:shadow-sm">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground">
                <Icons.fileUp className="h-5 w-5" />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">
                  上傳我的修課資料
                </span>
                <span className="mt-0.5 block text-xs leading-relaxed text-muted-foreground">
                  自願上傳並確認校務系統 PDF，取得個人化學分分析與選課建議
                </span>
              </span>
              <Icons.chevronDown className="h-4 w-4 -rotate-90 text-muted-foreground" />
            </button>
          }
        />

        <button
          onClick={startNew}
          disabled={createConversation.isPending}
          className="group flex items-center gap-3 rounded-xl border border-dashed bg-card p-4 text-left transition-all hover:border-primary/50 hover:shadow-sm disabled:opacity-50"
        >
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary transition-colors group-hover:bg-primary group-hover:text-primary-foreground">
            <Icons.sparkles className="h-[18px] w-[18px]" />
          </span>
          <span className="min-w-0">
            <span className="block text-sm font-medium">開啟新對話</span>
            <span className="block text-xs text-muted-foreground">
              選擇服務領域，或直接輸入自己的問題
            </span>
          </span>
        </button>

        {isLoading ? (
          <div className="flex flex-col gap-2">
            {[1, 2, 3].map((i) => (
              <Skeleton key={i} className="h-16 w-full rounded-xl" />
            ))}
          </div>
        ) : !conversations || conversations.length === 0 ? (
          <div className="rounded-xl border bg-card px-4 py-12 text-center">
            <Icons.searchCode className="mx-auto mb-3 h-7 w-7 text-muted-foreground/50" />
            <p className="text-sm font-medium">還沒有任何對話</p>
            <p className="mt-0.5 text-xs text-muted-foreground">
              按上面的「開啟新對話」開始
            </p>
          </div>
        ) : (
          <div className="flex flex-col gap-2">
            {conversations.map((conversation) => (
              <div
                key={conversation.id}
                className="group flex items-center gap-3 rounded-xl border bg-card transition-all hover:border-primary/40 hover:shadow-sm"
              >
                <button
                  onClick={() => navigate(`/c/${conversation.id}`)}
                  className="flex min-w-0 flex-1 items-center gap-3 p-4 text-left"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-muted">
                    <Icons.brain className="h-[18px] w-[18px] text-muted-foreground" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {conversation.title}
                    </span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {conversation.runCount} 則請求 ·{" "}
                      {formatDistanceToNow(new Date(conversation.updatedAt), {
                        addSuffix: true,
                      })}
                    </span>
                  </span>
                </button>

                <Button
                  variant="ghost"
                  size="icon"
                  className="mr-2 h-7 w-7 shrink-0 rounded-full text-muted-foreground opacity-0 transition-opacity hover:text-destructive focus-visible:opacity-100 group-hover:opacity-100"
                  onClick={() => remove(conversation.id)}
                  disabled={deleteConversation.isPending}
                  aria-label={`刪除對話 ${conversation.title}`}
                >
                  <Icons.x className="h-4 w-4" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}
