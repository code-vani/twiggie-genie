import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw, Sparkles } from 'lucide-react';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
}

/**
 * Prevents blank white screens if a runtime render error occurs inside the preview iframe.
 * Shows a clean, non-technical recovery screen without exposing stack traces.
 */
export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = { hasError: false };

  static getDerivedStateFromError(): ErrorBoundaryState {
    return { hasError: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Twiggy Genie UI boundary caught an error:', error.message, info.componentStack);
  }

  handleReload = () => {
    this.setState({ hasError: false });
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen flex items-center justify-center p-6 bg-gradient-to-br from-[#f6edff] via-[#fdf2f8] to-[#f3e8ff] text-[#251234]">
        <div className="w-full max-w-md rounded-3xl border border-[#e3cef2] bg-white/90 backdrop-blur-xl p-8 text-center shadow-[0_24px_60px_-20px_rgba(107,33,168,0.28)] space-y-5">
          <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-[#6d28d9] via-[#a855f7] to-[#ec4899] text-white shadow-lg shadow-[#9333ea]/25">
            <Sparkles className="h-7 w-7" />
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold tracking-tight">Something interrupted the view</h1>
            <p className="text-sm text-[#5e3f78] leading-relaxed">
              Twiggy Genie encountered an unexpected display issue. Reload the preview to restore your session cleanly.
            </p>
          </div>
          <button
            type="button"
            onClick={this.handleReload}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-[#5b21b6] via-[#9333ea] to-[#db2777] px-5 py-2.5 text-sm font-semibold text-white shadow-md shadow-[#9333ea]/25 hover:opacity-95 cursor-pointer"
          >
            <RefreshCw className="h-4 w-4" />
            Reload Twiggy Genie
          </button>
        </div>
      </div>
    );
  }
}
