import { useState } from 'react';
import { useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import {
  getGetCurrentUserQueryKey,
  useLogin,
  useRegister,
} from '@workspace/api-client-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icons } from '@/components/icons';
import { MASCOT_NAME, MascotAvatar, PRODUCT_NAME } from '@/components/mascot';
import { cn } from '@/lib/utils';

type Mode = 'login' | 'register';

export default function Login() {
  const [, navigate] = useLocation();
  const queryClient = useQueryClient();

  const [mode, setMode] = useState<Mode>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');

  const login = useLogin();
  const register = useRegister();
  const pending = login.isPending || register.isPending;

  const onSuccess = () => {
    // 讓 /auth/me 重抓，AuthGate 才會放行
    queryClient.invalidateQueries({ queryKey: getGetCurrentUserQueryKey() });
    navigate('/');
  };

  const submit = () => {
    if (!username.trim() || !password) {
      toast.error('請輸入帳號與密碼');
      return;
    }

    if (mode === 'login') {
      login.mutate(
        { data: { username: username.trim(), password } },
        {
          onSuccess,
          onError: () => toast.error('帳號或密碼錯誤'),
        },
      );
      return;
    }

    if (password.length < 8) {
      toast.error('密碼至少 8 個字');
      return;
    }

    register.mutate(
      {
        data: {
          username: username.trim(),
          password,
          displayName: displayName.trim() || undefined,
        },
      },
      {
        onSuccess,
        onError: (error) => {
          const status = (error as { status?: number } | null)?.status;
          toast.error(
            status === 409
              ? '此帳號已被使用'
              : '註冊失敗：帳號需 3-32 字（英數、_ . -），密碼至少 8 字',
          );
        },
      },
    );
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-background px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-7 text-center">
          <MascotAvatar className="mx-auto mb-3 h-16 w-16" />
          <h1 className="text-xl font-semibold tracking-tight">
            {PRODUCT_NAME} · {MASCOT_NAME}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            校園行政服務調度主控台
          </p>
        </div>

        <div className="rounded-xl border bg-card p-5 shadow-sm">
          {/* 登入 / 註冊切換 */}
          <div className="mb-5 flex gap-1 rounded-lg bg-muted p-1">
            {(['login', 'register'] as const).map((value) => (
              <button
                key={value}
                onClick={() => setMode(value)}
                className={cn(
                  'flex-1 rounded-md py-1.5 text-sm font-medium transition-colors',
                  mode === value
                    ? 'bg-background shadow-sm'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {value === 'login' ? '登入' : '註冊'}
              </button>
            ))}
          </div>

          <div className="flex flex-col gap-3">
            <div className="flex flex-col gap-1.5">
              <label htmlFor="username" className="text-xs font-medium">
                帳號
              </label>
              <Input
                id="username"
                autoComplete="username"
                value={username}
                onChange={(event) => setUsername(event.target.value)}
                placeholder="例如 b11205033"
              />
            </div>

            {mode === 'register' && (
              <div className="flex flex-col gap-1.5">
                <label htmlFor="displayName" className="text-xs font-medium">
                  顯示名稱 <span className="text-muted-foreground">（可留空）</span>
                </label>
                <Input
                  id="displayName"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="例如 陳同學"
                />
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor="password" className="text-xs font-medium">
                密碼
                {mode === 'register' && (
                  <span className="ml-1 text-muted-foreground">（至少 8 字）</span>
                )}
              </label>
              <Input
                id="password"
                type="password"
                autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') submit();
                }}
                placeholder="••••••••"
              />
            </div>

            <Button className="mt-1.5 w-full" onClick={submit} disabled={pending}>
              {pending ? '處理中…' : mode === 'login' ? '登入' : '建立帳號'}
            </Button>
          </div>
        </div>

        {/* Demo 帳號提示：由 SEED_DEMO_USERS 建立 */}
        <div className="mt-4 rounded-lg border border-dashed bg-muted/40 p-3">
          <p className="mb-1.5 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            <Icons.sparkles className="h-3.5 w-3.5" />
            Demo 帳號
          </p>
          <p className="mb-2 font-mono text-xs">
            demo / campusflow
            <span className="ml-2 font-sans text-muted-foreground">或</span>
            <span className="ml-2">demo2 / campusflow</span>
          </p>
          <button
            onClick={() => {
              setMode('login');
              setUsername('demo');
              setPassword('campusflow');
            }}
            className="text-xs text-primary underline-offset-2 hover:underline"
          >
            填入 demo 帳號
          </button>
        </div>

        <p className="mt-4 text-center text-[11px] leading-relaxed text-muted-foreground">
          密碼以 scrypt 加鹽雜湊儲存，session 使用 httpOnly cookie。
          <br />
          此為競賽原型，請勿使用你在其他服務的真實密碼。
        </p>
      </div>
    </div>
  );
}
