import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { installDevErrorReporter } from '@/lib/dev-error-reporter';

import './index.css';
import './inner-pages.css';

// ErrorBoundary 只接得到 render 階段的錯誤。事件處理函式、await 失敗與
// 沒有 catch 的 Promise 不會經過它，所以開發時另外顯示在畫面上。
// production bundle 不含這段程式。
installDevErrorReporter();

createRoot(document.getElementById('root')!, {
  // ErrorBoundary 已經會顯示 render 階段的錯誤，所以這裡只記 console，
  // 不要再走 reportError() —— 否則同一個錯誤會被回報兩次。
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
