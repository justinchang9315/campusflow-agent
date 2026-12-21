import React, { Component, ErrorInfo, ReactNode } from "react";
import { AlertTriangle } from "lucide-react";

interface Props {
  children?: ReactNode;
  resetKey?: any;
}

interface State {
  hasError: boolean;
  error?: Error;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error("Uncaught error:", error, errorInfo);
  }

  public componentDidUpdate(prevProps: Props) {
    if (this.props.resetKey !== prevProps.resetKey) {
      this.setState({ hasError: false, error: undefined });
    }
  }

  public render() {
    if (this.state.hasError) {
      return (
        <div className="cf-inner flex min-h-dvh items-center justify-center p-4">
          <div className="cf-inner-card w-full max-w-md p-6">
            <div className="mb-4 flex items-center gap-2">
              <AlertTriangle aria-hidden="true" className="h-6 w-6 shrink-0 text-destructive" />
              <h2 className="cf-inner-heading">畫面載入時發生錯誤</h2>
            </div>
            <div className="mb-4 overflow-auto rounded-xl bg-destructive/10 p-3 font-mono text-sm">
              {this.state.error?.message}
            </div>
            <button
              className="cf-inner-cta inline-flex items-center justify-center bg-primary text-sm font-medium text-primary-foreground hover:bg-primary/90"
              onClick={() => this.setState({ hasError: false, error: undefined })}
            >
              再試一次
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
