import React from 'react';
import { RefreshCw } from 'lucide-react';
import { useNewBuild } from '../hooks/useNewBuild';

/** Плашка «вышла новая версия»: показывается, только если сайт обновили, пока вкладка открыта */
export const UpdateBanner: React.FC = () => {
  const stale = useNewBuild();
  if (!stale) return null;
  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[60] ui-panel px-4 py-2.5 flex items-center gap-3 text-[13px]" role="status">
      <span>Вышла новая версия LineOps</span>
      <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => window.location.reload()}>
        <RefreshCw className="w-3.5 h-3.5" /> Обновить
      </button>
    </div>
  );
};
