import React from 'react';
import { LogoMark } from './Logo';
import { RefreshCw, RotateCcw } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  fallbackTitle?: string;
}

interface ErrorBoundaryState {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, error: null };
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, error };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo) {
    console.error('[LineOps ErrorBoundary] Caught render error:', error, info);
  }

  handleReload = () => {
    window.location.reload();
  };

  handleReset = () => {
    try {
      // Очищаем потенциально поврежденные снимки и сессии
      const keysToKeep = new Set(['lineops.sound.enabled']);
      const toRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith('lineops.') && !keysToKeep.has(key)) {
          toRemove.push(key);
        }
      }
      for (const key of toRemove) localStorage.removeItem(key);
      sessionStorage.clear();
    } catch {}
    window.location.reload();
  };

  render() {
    if (this.state.hasError) {
      return (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 select-none"
          style={{ background: 'var(--bg, #0a0e13)', color: 'var(--text, #e7edf4)' }}
        >
          <div
            className="w-full max-w-[440px] rounded-2xl p-6 flex flex-col items-center text-center space-y-4"
            style={{
              background: 'var(--surface, #111720)',
              border: '1px solid var(--border, #222c39)',
              boxShadow: 'var(--shadow, 0 12px 36px rgba(0,0,0,0.45))'
            }}
          >
            <div className="w-12 h-12 rounded-xl flex items-center justify-center" style={{ background: 'var(--surface-2, #171f2a)' }}>
              <LogoMark height={32} />
            </div>

            <div className="space-y-1.5">
              <h2 className="text-[17px] font-semibold text-white">
                {this.props.fallbackTitle || 'Ошибка отображения интерфейса'}
              </h2>
              <p className="text-[12.5px] leading-relaxed" style={{ color: 'var(--text-2, #a3afbd)' }}>
                Произошел сбой при отрисовке экрана. Попробуйте обновить страницу или сбросить локальный кэш смены.
              </p>
              {this.state.error?.message && (
                <div
                  className="mt-2 p-2.5 rounded-lg text-left text-[11px] font-mono break-all line-clamp-3 overflow-hidden select-text"
                  style={{ background: 'rgba(242, 96, 92, 0.1)', color: 'var(--danger, #f2605c)', border: '1px solid rgba(242, 96, 92, 0.2)' }}
                >
                  {this.state.error.message}
                </div>
              )}
            </div>

            <div className="flex flex-col w-full gap-2 pt-2">
              <button
                type="button"
                className="ui-btn ui-btn-primary w-full justify-center gap-2"
                style={{ height: 42 }}
                onClick={this.handleReload}
              >
                <RefreshCw size={15} />
                <span>Обновить страницу</span>
              </button>

              <button
                type="button"
                className="ui-btn w-full justify-center gap-2"
                style={{ height: 38 }}
                onClick={this.handleReset}
              >
                <RotateCcw size={14} />
                <span>Сбросить кэш и войти заново</span>
              </button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
