import { useState, type ReactNode } from 'react';
import { useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useDeleteAccount } from '@workspace/api-client-react';
import { toast } from 'sonner';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { clearChatDrafts } from '@/lib/chat-draft';

/**
 * 刪除帳號。封測待辦清單 §2。
 *
 * 要求重新輸入密碼，不是因為前端信不過使用者，是因為伺服器會再驗一次 ——
 * 這裡只是不要讓人按到最後才發現少填。刪除不可逆，一個開著沒關的
 * session 不應該足以刪掉一個帳號。
 */
export function DeleteAccountDialog({ trigger }: { trigger: ReactNode }) {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState('');

  const deleteAccount = useDeleteAccount();

  const submit = () => {
    if (!password) {
      toast.error('請輸入密碼');
      return;
    }

    deleteAccount.mutate(
      { data: { password } },
      {
        onSuccess: () => {
          // 快取裡還留著剛被刪掉那個人的對話與摘要，一定要清乾淨再離開，
          // 否則下一個在同一台電腦登入的人會先看到前一個人的標題。
          clearChatDrafts();
          queryClient.clear();
          setOpen(false);
          navigate('/login');
          toast.success('帳號已刪除');
        },
        onError: (error) => {
          const status = (error as { status?: number } | null)?.status;
          toast.error(status === 401 ? '密碼錯誤' : '刪除失敗，請稍後再試');
        },
      },
    );
  };

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setPassword('');
      }}
    >
      <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>刪除我的帳號</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              <p>
                這會一併刪掉你的所有對話、執行紀錄、上傳後的修課摘要與課表草稿。
                <strong className="text-foreground">這個動作無法復原。</strong>
              </p>
              <p>請輸入密碼確認。</p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>

        <Input
          type="password"
          autoComplete="current-password"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
          }}
          placeholder="密碼"
          aria-label="密碼"
        />

        <AlertDialogFooter>
          <AlertDialogCancel disabled={deleteAccount.isPending}>取消</AlertDialogCancel>
          {/* 不用 AlertDialogAction：它按下就關閉，而這裡要等伺服器回覆。 */}
          <Button variant="destructive" onClick={submit} disabled={deleteAccount.isPending}>
            {deleteAccount.isPending ? '刪除中…' : '永久刪除'}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
