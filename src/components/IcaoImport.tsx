/**
 * ============================================================================
 * АЭРОПОРТ ПО КОДУ ИЗ OPENSTREETMAP
 * ----------------------------------------------------------------------------
 * Кнопка с формой для редактора полигона: код ИКАО (UUWW), ИАТА (VKO),
 * внутренний код (ВНК) или название (Внуково). Аэропорт строится теми же
 * правилами, что Шереметьево (airportBuilder), и рисуется так же: разметка
 * стоянок в масштабе, перроны, рулёжки. После загрузки — отчёт: что найдено,
 * что достроено по допущениям и чего в OSM не хватает.
 * Сеть используется только по явному нажатию; рядом есть «Пример без сети».
 * Данные © участники OpenStreetMap (ODbL).
 * ============================================================================
 */

import React, { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, CheckCircle2, Globe2, Loader2, Map as MapIcon, PencilRuler } from 'lucide-react';
import { importAirport, OsmImportError, resolveAirportCode } from '../services/osmImport';
import { buildAirportModel, type AirportModel, type OverpassGeomResponse } from '../services/airportBuilder';
import { loadAirportIndex, type CatalogAirport } from '../services/airportCatalog';

interface IcaoImportProps {
  /** Модель построена: openOnMap — сразу сделать аэродромом смены, иначе положить в редактор */
  onImported: (model: AirportModel, openOnMap: boolean) => void;
}

/** Быстрый выбор: крупные аэропорты России */
const QUICK = ['SVO', 'VKO', 'DME', 'LED', 'AER', 'KZN'];

const CHECK_ICON = {
  ok: <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-[1px]" style={{ color: 'var(--ok)' }} />,
  warn: <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-[1px]" style={{ color: 'var(--warn)' }} />,
  error: <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-[1px]" style={{ color: 'var(--danger)' }} />
};

export const IcaoImport: React.FC<IcaoImportProps> = ({ onImported }) => {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('VKO');
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [model, setModel] = useState<AirportModel | null>(null);
  // Каталог аэропортов России, выкачанный вместе с сайтом: выпадающий список работает без сети
  const [catalog, setCatalog] = useState<CatalogAirport[] | null>(null);
  useEffect(() => {
    if (!open || catalog) return;
    let alive = true;
    loadAirportIndex().then(idx => { if (alive) setCatalog(idx ? idx.airports.filter(a => a.mapped) : []); });
    return () => { alive = false; };
  }, [open, catalog]);

  const load = async (input = code) => {
    const resolved = resolveAirportCode(input);
    if (!resolved) {
      setError('Введите код ИКАО (UUWW), ИАТА (VKO) или название аэропорта (Внуково).');
      return;
    }
    setCode(input);
    const cached = catalog?.some(a => a.icao === resolved.code);
    setLoading(cached ? `Строим ${resolved.note} из каталога…` : `Загружаем ${resolved.note} из OpenStreetMap — до минуты…`);
    setError(null);
    setModel(null);
    try {
      setModel(await importAirport(input));
    } catch (err) {
      setError(err instanceof OsmImportError ? err.message : 'Не удалось загрузить аэропорт.');
    } finally {
      setLoading(null);
    }
  };

  const loadExample = async () => {
    setLoading('Строим Внуково из сохранённого снимка…');
    setError(null);
    setModel(null);
    try {
      // снимок грузится отдельным файлом только по нажатию: в основной сборке его нет
      const snapshot = (await import('../services/__fixtures__/UUWW.osm.json')).default as unknown as OverpassGeomResponse;
      setModel(buildAirportModel(snapshot, 'UUWW'));
    } catch {
      setError('Не удалось построить пример.');
    } finally {
      setLoading(null);
    }
  };

  const finish = (openOnMap: boolean) => {
    if (!model) return;
    onImported(model, openOnMap);
    setOpen(false);
    setModel(null);
  };

  const r = model?.report;
  const hasError = !!r?.checks.some(c => c.level === 'error');

  return (
    <div className="relative">
      <button
        className={`ui-btn ${open ? 'ui-btn-active' : ''}`}
        onClick={() => setOpen(v => !v)}
        title="Загрузить аэропорт из OpenStreetMap по коду ИКАО, ИАТА или названию"
      >
        <Globe2 className="w-4 h-4" /> <span className="hidden xl:inline">Аэропорт по коду</span>
      </button>
      {open && (
        <div className="ui-panel absolute top-full right-0 mt-2 w-[400px] p-3 z-50 space-y-2.5">
          <div>
            <div className="text-[13px] font-semibold">Аэропорт из OpenStreetMap</div>
            <div className="text-[12px] leading-snug mt-0.5" style={{ color: 'var(--text-3)' }}>
              Код ИКАО (UUWW), ИАТА (VKO) или название (Внуково). Стоянки, служебные дороги, перроны и здания строятся по тем же правилам, что карта Шереметьево.
            </div>
          </div>
          <div className="flex gap-2">
            <input
              className="ui-input flex-1"
              value={code}
              maxLength={40}
              onChange={e => setCode(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') void load(); }}
              placeholder="VKO, UUWW или Внуково"
              aria-label="Код или название аэропорта"
            />
            <button className="ui-btn ui-btn-primary" onClick={() => void load()} disabled={!!loading}>
              {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : 'Загрузить'}
            </button>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {QUICK.map(q => (
              <button key={q} className="ui-btn ui-btn-sm" disabled={!!loading} onClick={() => void load(q)}>{q}</button>
            ))}
            <button className="ui-btn ui-btn-sm" disabled={!!loading} onClick={() => void loadExample()} title="Внуково из снимка OSM в проекте — без интернета">
              Пример без сети
            </button>
          </div>
          {catalog && catalog.length > 0 && (
            <select
              className="ui-input w-full"
              value=""
              disabled={!!loading}
              onChange={e => { if (e.target.value) void load(e.target.value); }}
              aria-label="Аэропорты России из каталога"
              title="Снимки OSM выкачаны вместе с сайтом: схема строится без интернета"
            >
              <option value="">Аэропорты России · {catalog.length} в каталоге, без сети</option>
              {catalog.map(a => (
                <option key={a.icao} value={a.icao}>{a.name} — {a.icao}{a.iata ? ` / ${a.iata}` : ''} · {a.stands} ст.</option>
              ))}
            </select>
          )}
          {loading && <div className="text-[12px] flex items-center gap-1.5" style={{ color: 'var(--text-2)' }}><Loader2 className="w-3.5 h-3.5 animate-spin" />{loading}</div>}
          {error && <div className="text-[12px]" style={{ color: 'var(--danger)' }}>{error}</div>}

          {r && (
            <div className="rounded-lg p-2.5 space-y-2" style={{ background: 'var(--surface-2)' }}>
              <div className="flex items-baseline justify-between gap-2">
                <div className="text-[13px] font-semibold truncate">{r.name}</div>
                <div className="text-[11px] num shrink-0" style={{ color: 'var(--text-3)' }}>
                  {[r.icao, r.iata].filter(Boolean).join(' · ')}{r.snapshot ? ` · OSM ${r.snapshot}` : ''}
                </div>
              </div>
              <div className="grid grid-cols-4 gap-1.5 text-center">
                {[
                  ['стоянок', r.counts.stands],
                  ['км дорог', r.counts.roadKm],
                  ['терминалов', r.counts.terminals],
                  ['перронов', r.counts.aprons]
                ].map(([label, value]) => (
                  <div key={label as string} className="rounded-md py-1" style={{ background: 'var(--surface)' }}>
                    <div className="text-[15px] font-semibold num">{value}</div>
                    <div className="text-[10.5px]" style={{ color: 'var(--text-3)' }}>{label}</div>
                  </div>
                ))}
              </div>
              <ul className="space-y-1 max-h-[220px] overflow-y-auto pr-1">
                {r.checks.map((c, i) => (
                  <li key={i} className="flex gap-1.5 text-[11.5px] leading-snug" style={{ color: 'var(--text-2)' }}>
                    {CHECK_ICON[c.level]}<span>{c.text}</span>
                  </li>
                ))}
              </ul>
              <div className="flex gap-2 pt-0.5">
                <button className="ui-btn ui-btn-primary flex-1" onClick={() => finish(true)} disabled={hasError} title={hasError ? 'Есть ошибки схемы — откройте в редакторе' : 'Сделать аэродромом смены'}>
                  <MapIcon className="w-4 h-4" /> Открыть на карте
                </button>
                <button className="ui-btn flex-1" onClick={() => finish(false)}>
                  <PencilRuler className="w-4 h-4" /> В редактор
                </button>
              </div>
            </div>
          )}
          <div className="text-[11px]" style={{ color: 'var(--text-3)' }}>Данные © участники OpenStreetMap (ODbL)</div>
        </div>
      )}
    </div>
  );
};

export default IcaoImport;
