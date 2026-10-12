/**
 * ============================================================================
 * ИМПОРТ АЭРОПОРТА ПО КОДУ ИКАО (OpenStreetMap)
 * ----------------------------------------------------------------------------
 * Небольшая кнопка с выпадающей формой для редактора полигона. Сеть используется
 * только по явному нажатию «Загрузить»; рядом есть «Пример без сети».
 * Данные © участники OpenStreetMap (ODbL).
 * ============================================================================
 */

import React, { useState } from 'react';
import { Globe2, Loader2 } from 'lucide-react';
import {
  buildLayoutFromOverpass,
  importAirportByIcao,
  isValidIcao,
  OsmImportError,
  type OsmImportResult,
  type OverpassResponse
} from '../services/osmImport';
import exampleUuee from '../services/__fixtures__/UUEE.overpass.json';

interface IcaoImportProps {
  /** Схема построена: редактор кладёт её на холст */
  onImported: (result: OsmImportResult) => void;
}

export const IcaoImport: React.FC<IcaoImportProps> = ({ onImported }) => {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('UUEE');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const finish = (result: OsmImportResult) => {
    setError(null);
    setOpen(false);
    onImported(result);
  };

  const load = async () => {
    const icao = code.trim().toUpperCase();
    if (!isValidIcao(icao)) {
      setError('Код ИКАО — четыре латинские буквы, например UUEE.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      finish(await importAirportByIcao(icao));
    } catch (err) {
      setError(err instanceof OsmImportError ? err.message : 'Не удалось загрузить аэропорт.');
    } finally {
      setLoading(false);
    }
  };

  const loadExample = () => {
    try {
      finish(buildLayoutFromOverpass(exampleUuee as unknown as OverpassResponse, 'UUEE'));
    } catch {
      setError('Не удалось построить пример.');
    }
  };

  return (
    <div className="relative">
      <button
        className={`ui-btn ${open ? 'ui-btn-active' : ''}`}
        onClick={() => setOpen(v => !v)}
        title="Загрузить аэропорт по коду ИКАО из OpenStreetMap"
      >
        <Globe2 className="w-4 h-4" /> <span className="hidden xl:inline">По коду ИКАО</span>
      </button>
      {open && (
        <div className="ui-panel absolute top-full right-0 mt-2 w-[300px] p-3 z-50 space-y-2">
          <div className="text-[13px] font-semibold">Аэропорт из OpenStreetMap</div>
          <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
            Рулёжки и стоянки загружаются по коду ИКАО. ВПП в маршруты не входит. Загрузка может занять до минуты.
          </div>
          <div className="flex gap-2">
            <input
              className="ui-input flex-1 uppercase"
              value={code}
              maxLength={4}
              onChange={e => setCode(e.target.value.toUpperCase())}
              onKeyDown={e => { if (e.key === 'Enter') void load(); }}
              placeholder="UUEE"
              aria-label="Код ИКАО"
            />
            <button className="ui-btn ui-btn-primary" onClick={() => void load()} disabled={loading}>
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Загрузить'}
            </button>
          </div>
          <button className="ui-btn w-full" onClick={loadExample} disabled={loading}>Пример без сети</button>
          {error && <div className="text-[12px]" style={{ color: 'var(--danger)' }}>{error}</div>}
          <div className="text-[11px]" style={{ color: 'var(--text-3)' }}>Данные © участники OpenStreetMap (ODbL)</div>
        </div>
      )}
    </div>
  );
};

export default IcaoImport;
