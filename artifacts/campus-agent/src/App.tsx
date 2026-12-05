import { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from 'sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { Icons } from '@/components/icons';
import Login from '@/pages/login';
import Conversations from '@/pages/conversations';
import Chat from '@/pages/chat';
import Workspace from '@/pages/workspace';
import NotFound from '@/pages/not-found';
import { useGetCurrentUser } from '@workspace/api-client-react';
import {
  Redirect,
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // 401 是「還沒登入」而不是暫時性錯誤，重試只會多打三次
      retry: (failureCount, error) => {
        const status = (error as { status?: number } | null)?.status;
        if (status === 401 || status === 404) return false;
        return failureCount < 2;
      },
    },
  },
});

function FullScreenSpinner() {
  return (
    <div className="flex min-h-screen items-center justify-center bg-slate-50 dark:bg-slate-950">
      <Icons.activity className="h-5 w-5 animate-pulse text-muted-foreground" />
    </div>
  );
}

/**
 * 未登入一律導到 /login。
 *
 * 判斷依據是 GET /auth/me 的結果 —— session 是 httpOnly cookie，
 * JS 讀不到，所以登入狀態只能問伺服器，不能自己從 localStorage 推。
 */
function AuthGate({ children }: { children: ReactNode }) {
  const { data: user, isLoading, isError } = useGetCurrentUser();

  if (isLoading) return <FullScreenSpinner />;
  if (isError || !user) return <Redirect to="/login" />;

  return <>{children}</>;
}

/** 已登入時不該再看到登入頁。 */
function GuestOnly({ children }: { children: ReactNode }) {
  const { data: user, isLoading } = useGetCurrentUser();

  if (isLoading) return <FullScreenSpinner />;
  if (user) return <Redirect to="/" />;

  return <>{children}</>;
}

function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/login">
          <GuestOnly>
            <Login />
          </GuestOnly>
        </Route>

        <Route path="/">
          <AuthGate>
            <Conversations />
          </AuthGate>
        </Route>

        <Route path="/c/:id">
          {(params) => (
            <AuthGate>
              <Chat conversationId={params.id!} />
            </AuthGate>
          )}
        </Route>

        <Route path="/workspace/:id">
          {(params) => (
            <AuthGate>
              <Workspace workspaceId={params.id!} />
            </AuthGate>
          )}
        </Route>

        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL.replace(/\/$/, '')}>
          <Router />
        </WouterRouter>
        <Toaster position="bottom-right" richColors />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
