import { useRef, useState } from "react";
import { Link, useLocation } from "wouter";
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
import { zhTW } from "date-fns/locale";
import {
  ArrowRight,
  ChevronRight,
  CircleAlert,
  House,
  LogOut,
  MessageSquareMore,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Icons } from "@/components/icons";
import { DeleteAccountDialog } from "@/components/delete-account-dialog";
import {
  MASCOT_NAME,
  MascotAvatar,
  PRODUCT_NAME,
} from "@/components/mascot";
import { StudentRecordsDialog } from "@/components/student-records-dialog";
import { SystemGuideDialog } from "@/components/system-guide-dialog";
import { WorkspaceTimer } from "@/components/workspace-timer";
import { clearChatDrafts, saveChatDraft } from "@/lib/chat-draft";
import "./conversations.css";

/**
 * 登入後的學生工作台。側欄僅用於首頁，聊天頁有自己的工作區面板。
 */
export default function Conversations() {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const recordsCard = useRef<HTMLButtonElement>(null);
  const recordsSidebar = useRef<HTMLButtonElement>(null);
  const openedRecordsFromSidebar = useRef(false);
  const [recordsOpen, setRecordsOpen] = useState(false);
  const [historySearch, setHistorySearch] = useState("");

  const { data: user } = useGetCurrentUser();
  const { data: conversations, isLoading } = useListConversations();

  const createConversation = useCreateConversation();
  const deleteConversation = useDeleteConversation();
  const logout = useLogout();
  const orderedConversations = [...(conversations ?? [])].sort(
    (a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt),
  );
  const historyQuery = historySearch.trim().toLowerCase();
  const visibleConversations = orderedConversations.filter((conversation) =>
    (conversation.title || "新對話").toLowerCase().includes(historyQuery),
  );

  const startNew = () => {
    if (createConversation.isPending) return;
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
    if (deleteConversation.isPending || !window.confirm("確定刪除這則對話？")) return;
    deleteConversation.mutate(
      { id },
      {
        onSuccess: () => {
          toast.success("對話已刪除");
          saveChatDraft(id, "");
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
        clearChatDrafts();
        queryClient.clear();
        queryClient.invalidateQueries({
          queryKey: getGetCurrentUserQueryKey(),
        });
        navigate("/login");
      },
    });
  };

  const openRecordsFromSidebar = () => {
    openedRecordsFromSidebar.current = true;
    recordsCard.current?.click();
  };

  // Radix restores focus to its trigger. Forward it to the sidebar when it opened the dialog.
  const restoreRecordsFocus = () => {
    if (openedRecordsFromSidebar.current) {
      openedRecordsFromSidebar.current = false;
      recordsSidebar.current?.focus();
    }
  };

  return (
    <div className="cf-home">
      <aside className="cf-home-sidebar" aria-label="學生工作台導覽">
        <div className="cf-home-brand">
          <MascotAvatar className="cf-home-logo" />
          <div>
            <p>{PRODUCT_NAME}・{MASCOT_NAME}</p>
            <p>校園學習助理</p>
          </div>
        </div>

        <nav className="cf-home-nav" aria-label="首頁操作">
          <Link href="/" className="cf-home-nav-item" aria-current="page">
            <House aria-hidden="true" />
            首頁總覽
          </Link>
          <button
            type="button"
            className="cf-home-nav-item cf-home-nav-primary"
            onClick={startNew}
            disabled={createConversation.isPending}
          >
            <Icons.plus aria-hidden="true" />
            開啟新對話
          </button>
          <button
            type="button"
            ref={recordsSidebar}
            className="cf-home-nav-item"
            aria-haspopup="dialog"
            aria-expanded={recordsOpen}
            onClick={openRecordsFromSidebar}
          >
            <Icons.fileUp aria-hidden="true" />
            上傳我的修課資料
          </button>
        </nav>

        <nav className="cf-home-sidebar-history" aria-labelledby="cf-home-history-label">
          <h2 id="cf-home-history-label">歷史對話</h2>
          <div className="cf-home-history-scroll" aria-busy={isLoading}>
            {isLoading ? (
              <Skeleton className="h-12 w-full rounded-lg" />
            ) : !conversations?.length ? (
              <p className="cf-home-sidebar-empty">還沒有任何對話</p>
            ) : (
              <ul className="cf-home-list">
                {orderedConversations.map((conversation) => (
                  <li key={conversation.id}>
                    <button
                      type="button"
                      className="cf-home-nav-item cf-home-history-item"
                      onClick={() => navigate(`/c/${conversation.id}`)}
                    >
                      <MessageSquareMore aria-hidden="true" />
                      <span className="cf-home-history-details">
                        <span className="cf-home-history-title">{conversation.title || "新對話"}</span>
                        <span className="cf-home-history-meta">
                          {conversation.runCount} 則請求 ·{" "}
                          {formatDistanceToNow(new Date(conversation.updatedAt), {
                            addSuffix: true,
                            locale: zhTW,
                          })}
                        </span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </nav>

        <div className="cf-home-sidebar-footer">
          <SystemGuideDialog
            trigger={
              <button type="button" className="cf-home-nav-item">
                <Icons.help aria-hidden="true" />
                使用說明
              </button>
            }
          />
          <button
            type="button"
            className="cf-home-nav-item"
            onClick={signOut}
            disabled={logout.isPending}
          >
            <LogOut aria-hidden="true" />
            登出
          </button>
          <DeleteAccountDialog
            trigger={
              <button type="button" className="cf-home-nav-item">
                <Trash2 aria-hidden="true" />
                刪除我的帳號
              </button>
            }
          />
          <div className="cf-home-profile">
            <span className="cf-home-profile-avatar" aria-hidden="true">
              {user ? Array.from(user.displayName)[0] : <Icons.user />}
            </span>
            <div>
              <p>{user?.displayName ?? "…"}</p>
              {user && <p>{user.username}</p>}
            </div>
          </div>
        </div>
      </aside>

      <main className="cf-home-main">
        <p className="cf-home-breadcrumb">
          首頁 <span aria-hidden="true">/</span> 學生工作台
        </p>
        <WorkspaceTimer />

        <aside className="cf-home-notice" aria-labelledby="cf-home-notice-title">
          <CircleAlert aria-hidden="true" />
          <div>
            <p id="cf-home-notice-title">封閉試用版 · 非校方正式系統</p>
            <p>
              這是學生自行開發的測試系統，未連接 Portal、選課系統或任何校務 API，
              回答屬於依公開資料整理的非官方內容，不能作為正式答覆。重要事項請向系辦或教務處確認。
            </p>
          </div>
        </aside>

        <section className="cf-home-hero" aria-labelledby="cf-home-greeting">
          <div className="cf-home-hero-text">
            <h1 id="cf-home-greeting">{user ? `你好，${user.displayName}！` : "你好！"}</h1>
            <p>今天想完成什麼？</p>
          </div>
          <div className="cf-home-hero-art" aria-hidden="true">
            <img src={`${import.meta.env.BASE_URL}campus-hero.webp`} alt="" />
          </div>
        </section>

        <section aria-labelledby="cf-home-quick-title">
          <h2 id="cf-home-quick-title" className="cf-home-section-title">快速開始</h2>
          <div className="cf-home-actions">
            <button
              type="button"
              className="cf-home-action"
              onClick={startNew}
              disabled={createConversation.isPending}
            >
              <span className="cf-home-action-icon">
                <MessageSquareMore aria-hidden="true" />
              </span>
              <span className="cf-home-action-copy">
                <span>開啟新對話</span>
                <span>選擇服務領域，或直接輸入自己的問題，開始探索。</span>
              </span>
              <span className="cf-home-cta">
                開始對話 <ArrowRight aria-hidden="true" />
              </span>
            </button>

            <StudentRecordsDialog
              onOpenChange={setRecordsOpen}
              trigger={
                <button
                  type="button"
                  ref={recordsCard}
                  className="cf-home-action cf-home-action-records"
                  onFocus={restoreRecordsFocus}
                >
                  <span className="cf-home-action-icon">
                    <Icons.fileUp aria-hidden="true" />
                  </span>
                  <span className="cf-home-action-copy">
                    <span>上傳我的修課資料</span>
                    <span>自願上傳並確認校務系統 PDF，取得個人化學分分析與選課建議。</span>
                  </span>
                  <span className="cf-home-cta">
                    上傳修課資料 <ArrowRight aria-hidden="true" />
                  </span>
                </button>
              }
            />
          </div>
        </section>

        <section aria-labelledby="cf-home-recent-title" aria-busy={isLoading}>
          <div className="cf-home-history-heading">
            <h2 id="cf-home-recent-title" className="cf-home-section-title">
              繼續先前的對話
            </h2>
            {!!conversations?.length && (
              <Input
                type="search"
                aria-label="搜尋對話標題"
                placeholder="搜尋對話標題"
                className="cf-home-history-search"
                value={historySearch}
                onChange={(event) => setHistorySearch(event.target.value)}
              />
            )}
          </div>
          {isLoading ? (
            <div className="cf-home-list">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 w-full rounded-xl" />
              ))}
            </div>
          ) : !conversations?.length ? (
            <div className="cf-home-empty">
              <MessageSquareMore aria-hidden="true" />
              <p>還沒有任何對話</p>
              <p>按上面的「開啟新對話」開始</p>
            </div>
          ) : visibleConversations.length === 0 ? (
            <p className="cf-home-empty" role="status">沒有符合搜尋的對話</p>
          ) : (
            <ul className="cf-home-list">
              {visibleConversations.map((conversation) => (
                <li key={conversation.id} className="cf-home-conversation">
                  <button
                    type="button"
                    className="cf-home-conversation-link"
                    onClick={() => navigate(`/c/${conversation.id}`)}
                  >
                    <span className="cf-home-conversation-icon">
                      <MessageSquareMore aria-hidden="true" />
                    </span>
                    <span className="cf-home-history-details">
                      <span className="cf-home-history-title">{conversation.title || "新對話"}</span>
                      <span className="cf-home-history-meta">
                        {conversation.runCount} 則請求 ·{" "}
                        {formatDistanceToNow(new Date(conversation.updatedAt), {
                          addSuffix: true,
                          locale: zhTW,
                        })}
                      </span>
                    </span>
                    <ChevronRight className="cf-home-conversation-arrow" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="cf-home-delete"
                    onClick={() => remove(conversation.id)}
                    disabled={deleteConversation.isPending}
                    aria-label={`刪除對話 ${conversation.title || "新對話"}`}
                  >
                    <Icons.trash aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </main>
    </div>
  );
}
