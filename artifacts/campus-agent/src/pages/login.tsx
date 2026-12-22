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

    // 帳號與密碼的格式限制在 2026-12-10 為了方便測試而移除
    // （見 api-server 的 routes/auth.ts）。這裡刻意不留一套前端專屬的
    // 規則：前後端各有一套檢查遲早會分歧，而分歧那一刻使用者會看到
    // 「前端說可以、送出卻失敗」的欄位。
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
              : '註冊失敗，請確認帳號與密碼都有填（帳號 64 字內，密碼 200 字內）',
          );
        },
      },
    );
  };

  return (
    <main className="cf-inner flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-md">
        <div className="mb-6 flex flex-col items-center text-center">
          <MascotAvatar className="cf-inner-logo mb-4 h-14 w-14" />
          <h1 className="cf-inner-heading tracking-tight">
            {PRODUCT_NAME} · {MASCOT_NAME}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            校園行政服務調度主控台
          </p>
        </div>

        <div className="cf-inner-card p-5 sm:p-6">
          {/* 登入 / 註冊切換 */}
          <div className="cf-auth-switch mb-5 flex gap-1 bg-muted">
            {(['login', 'register'] as const).map((value) => (
              <button
                key={value}
                onClick={() => setMode(value)}
                aria-pressed={mode === value}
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
                className="cf-inner-input"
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
                  className="cf-inner-input"
                  value={displayName}
                  onChange={(event) => setDisplayName(event.target.value)}
                  placeholder="例如 陳同學"
                />
              </div>
            )}

            <div className="flex flex-col gap-1.5">
              <label htmlFor="password" className="text-xs font-medium">
                密碼
              </label>
              <Input
                id="password"
                className="cf-inner-input"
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

            <Button className="cf-inner-cta mt-1.5 w-full" onClick={submit} disabled={pending}>
              {pending ? '處理中…' : mode === 'login' ? '登入' : '建立帳號'}
            </Button>
          </div>
        </div>

        <p className="mt-4 text-center text-xs leading-relaxed text-muted-foreground">
          密碼以 scrypt 加鹽雜湊儲存，session 使用 httpOnly cookie。
          <br />
          目前為小規模試用版本，請勿使用你在其他服務的真實密碼。
        </p>
      </div>
    </main>
  );
}
