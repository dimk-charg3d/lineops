/** Вкладка «Новый вызов»: стоянка, неисправность из каталога, предложение системы и объяснение отбора */
import React from 'react';
import { CategoryCode, CrewRequirement, REQUEST_SOURCE_LABEL, Stand } from '../../types';
import { getFaultsBySystem, FAULT_CATALOG, FAULT_SYSTEMS } from '../../constants';
import { formatSimClock } from '../../utils/time';
import { can, deniedReason } from '../../core/roles';
import { AIRCRAFT_TYPES_BY_GROUP, licenseMark } from '../../core/qualification';
import { ChevronDown, ChevronRight, AlertTriangle } from 'lucide-react';
import { slaLimit, STAND_ROWS, STAND_COLS, cleanLabel, fmtMin, VehicleIcon } from './helpers';
import { renderFaultRow } from './faultRow';
import { buildCallTask } from '../../services/callFactory';
import { FreeTextCall } from './RequestsSection';
import { AssignmentTable, assignmentRows } from './AssignmentTable';
import { stockLine } from '../../services/partsLogistics';
import type { PanelModel } from './model';

const AIRCRAFT_LIST = [...AIRCRAFT_TYPES_BY_GROUP.NARROW, ...AIRCRAFT_TYPES_BY_GROUP.REGIONAL, ...AIRCRAFT_TYPES_BY_GROUP.WIDE];

const RU_HOMOGLYPHS: Record<string, string> = {
  'а': 'a', 'б': 'b', 'в': 'b', 'с': 'c', 'е': 'e', 'н': 'h', 'к': 'k',
  'м': 'm', 'о': 'o', 'р': 'p', 'т': 't', 'х': 'x', 'у': 'y'
};

const RU_PHONETICS: Record<string, string> = {
  'а': 'a', 'б': 'b', 'в': 'b', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e',
  'ж': 'j', 'з': 'z', 'и': 'i', 'й': 'y', 'к': 'k', 'л': 'l', 'м': 'm',
  'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r', 'с': 's', 'т': 't', 'у': 'u',
  'ф': 'f', 'х': 'h', 'ц': 'c', 'ч': 'ch', 'ш': 'sh', 'щ': 'sh', 'ы': 'y',
  'э': 'e', 'ю': 'yu', 'я': 'ya'
};

const KEYBOARD_RU_TO_EN: Record<string, string> = {
  'й':'q','ц':'w','у':'e','к':'r','е':'t','н':'y','г':'u','ш':'i','щ':'o','з':'p','х':'[','ъ':']',
  'ф':'a','ы':'s','в':'d','а':'f','п':'g','р':'h','о':'j','л':'k','д':'l','ж':';','э':'\'',
  'я':'z','ч':'x','с':'c','м':'v','и':'b','т':'n','ь':'m','б':',','ю':'.'
};

const KEYBOARD_EN_TO_RU: Record<string, string> = {
  'q':'й','w':'ц','e':'у','r':'к','t':'е','y':'н','u':'г','i':'ш','o':'щ','p':'з',
  'a':'ф','s':'ы','d':'в','f':'а','g':'п','h':'р','j':'о','k':'л','l':'д',
  'z':'я','x':'ч','c':'с','v':'м','b':'и','n':'т','m':'ь'
};

function matchesStandQuery(st: Stand, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;

  const qHomo = q.split('').map(c => RU_HOMOGLYPHS[c] ?? c).join('');
  const qPhon = q.split('').map(c => RU_PHONETICS[c] ?? c).join('');
  const qFromRu = q.split('').map(c => KEYBOARD_RU_TO_EN[c] ?? c).join('');
  const qFromEn = q.split('').map(c => KEYBOARD_EN_TO_RU[c] ?? c).join('');
  const queryVariants = [q, qHomo, qPhon, qFromRu, qFromEn];

  const targets = [
    st.label.toLowerCase(),
    st.aircraftType.toLowerCase(),
    st.offStand?.label?.toLowerCase() ?? '',
    st.offStand?.ref?.toLowerCase() ?? ''
  ].filter(Boolean);

  const allTargets = targets.flatMap(t => [
    t,
    t.split('').map(c => RU_HOMOGLYPHS[c] ?? c).join(''),
    t.split('').map(c => RU_PHONETICS[c] ?? c).join('')
  ]);

  return queryVariants.some(qv => allTargets.some(target => target.includes(qv)));
}

export function renderNewCall(m: PanelModel) {
  // Вызов со своим описанием, в том числе по сообщению извне
  const launchFree = (freeText: { name: string; ata: string; categoryCode: CategoryCode; requiredCrew?: CrewRequirement[] }) => {
    const task = m.currentStand && buildCallTask({
      id: `T-${Date.now().toString(36)}`,
      stand: m.currentStand,
      aircraftType: m.draftAircraft,
      tailNumber: m.draftTailInput.length >= 2 ? m.draftTailInput : m.draftTailDefault,
      freeText,
      requiredCrew: freeText.requiredCrew
    });
    if (!task) return;
    if (m.activeRequest) { task.requestId = m.activeRequest.id; m.setActiveRequest(null); }
    m.onLaunchTask(task);
    m.setFaultQuery('');
    m.onTabChange('CALLS');
  };
  const { role, candidates, recommendedId, pick, setPick, picked, pickReady, standOpenCall, draftAircraft, draftTailInput, draftTailDefault, setDraftAircraft, setDraftTail, onSelectStand, stands, tasks, systemId, setSystemId, faultQuery, setFaultQuery, standsOpen, setStandsOpen, standQuery, setStandQuery, setNeedPartChoice, aog, setAog, explainOpen, setExplainOpen, currentStand, selectedFault, searchResults, defaultPartName, needPart, partName, active, preview, previewCrew, previewEta, previewWithinSla, explanation } = m;
  return (
    <div className="space-y-4">
      <section>
        {(() => {
          const q = standQuery.trim();
          const realStands = stands.filter(st => !st.offStand);
          const filtered = q ? realStands.filter(st => matchesStandQuery(st, q)) : realStands;
          const standButton = (st: Stand) => {
            const busy = tasks.some(t => t.status !== 'COMPLETED' && t.standId === st.id);
            return (
              <button
                key={st.id}
                onClick={() => onSelectStand(st.id)}
                title={`${st.offStand ? `Борт вне стоянки: ${st.label} · ` : ''}${st.aircraftType}${busy ? ' · на стоянке уже есть вызов' : ''}`}
                className={`ui-btn ui-btn-sm num relative ${st.id === currentStand.id ? 'ui-btn-active' : ''}`}
                style={{ padding: '0 4px', ...(st.offStand ? { color: 'var(--danger)' } : {}) }}
              >
                {st.offStand ? (st.offStand.ref ?? st.offStand.label) : st.label}
                {busy && <span className="absolute top-1 right-1 w-1.5 h-1.5 rounded-full" style={{ background: 'var(--warn)' }} />}
              </button>
            );
          };
          return (
            <>
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <div className="ui-label shrink-0">Стоянка</div>
                <input
                  type="text"
                  className="ui-input py-0.5 px-2 text-[12px] h-6 w-44 font-mono placeholder:font-sans placeholder:text-[11px]"
                  placeholder="Поиск стоянки…"
                  value={standQuery}
                  onChange={e => setStandQuery(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter' && filtered.length > 0) {
                      onSelectStand(filtered[0].id);
                    }
                  }}
                  aria-label="Поиск стоянки"
                  autoComplete="off"
                  spellCheck={false}
                />
              </div>
              <div className="grid grid-cols-5 gap-1.5 max-h-[160px] overflow-y-auto pr-0.5">
                {filtered.map(standButton)}
              </div>
              {filtered.length === 0 && (
                <div className="text-[12px] py-2 text-center" style={{ color: 'var(--text-3)' }}>Такой стоянки нет</div>
              )}
            </>
          );
        })()}
        <div className="mt-2 grid grid-cols-[1fr_108px] gap-2">
          <label className="block min-w-0">
            <span className="ui-label">Борт на стоянке</span>
            <select className="ui-input mt-1 w-full" value={draftAircraft} disabled={!!standOpenCall} onChange={e => setDraftAircraft(e.target.value)} aria-label="Тип воздушного судна" title={standOpenCall ? 'На стоянке открыт вызов: борт уже указан' : undefined}>
              {!AIRCRAFT_LIST.includes(draftAircraft) && <option value={draftAircraft}>{draftAircraft}</option>}
              {AIRCRAFT_LIST.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </label>
          <label className="block min-w-0">
            <span className="ui-label">Номер</span>
            <input className="ui-input mt-1 w-full num" value={draftTailInput} placeholder={draftTailDefault} disabled={!!standOpenCall} maxLength={12} onChange={e => setDraftTail(e.target.value.replace(/[^A-Za-zА-Яа-я0-9-]/g, ''))} aria-label="Бортовой номер" />
          </label>
        </div>
      </section>

      <section>
        {m.activeRequest && (
          <div role="status" className="rounded-lg p-2.5 mb-2 space-y-2" style={{ border: '1px solid var(--danger)', background: 'color-mix(in srgb, var(--danger) 12%, transparent)' }}>
            <div className="text-[12.5px] font-semibold" style={{ color: 'var(--danger)' }}>По сообщению извне: {REQUEST_SOURCE_LABEL[m.activeRequest.source]}</div>
            <div className="text-[13.5px]">{m.activeRequest.text}</div>
            {m.requestSuggestions.map(f => renderFaultRow(m, f))}
            {!selectedFault && <FreeTextCall text={m.activeRequest.text} onAddType={m.onAddFaultType} onCreate={launchFree} />}
            <button className="ui-btn w-full" onClick={() => { m.setActiveRequest(null); m.onTabChange('CALLS'); }}>Вернуться к сообщению</button>
          </div>
        )}
        <div className="ui-label mb-1.5">Неисправность</div>
        <input
          className="ui-input w-full mb-1.5"
          placeholder="Поиск: «течь», «не греет», «ATA 29», «дым»…"
          value={faultQuery}
          onChange={e => setFaultQuery(e.target.value)}
          aria-label="Поиск по каталогу неисправностей"
        />
        {faultQuery.trim() ? (
          <div className="space-y-2">
            {searchResults.map(f => renderFaultRow(m, f))}
            {searchResults.length < 10 && m.currentStand && (
              <div className="pt-1">
                {searchResults.length > 0 && (
                  <div className="text-[11.5px] mb-1 font-semibold" style={{ color: 'var(--text-3)' }}>
                    Нет в списке? Создать вызов со своим описанием:
                  </div>
                )}
                <FreeTextCall
                  text={faultQuery.trim()}
                  onAddType={m.onAddFaultType}
                  onCreate={launchFree}
                />
              </div>
            )}
            {searchResults.length === 0 && (
              <div className="text-[12px] p-2" style={{ color: 'var(--text-3)' }}>В каталоге не найдено. Можно создать вызов с этим описанием выше.</div>
            )}
          </div>
        ) : (
          <div className="space-y-1.5">
            {FAULT_SYSTEMS.map(sys => {
              const faults = getFaultsBySystem(sys.id);
              const isOpen = sys.id === systemId;
              const hasSelected = !!selectedFault && faults.some(f => f.id === selectedFault.id);
              return (
                <div key={sys.id} className="space-y-1">
                  <button
                    onClick={() => setSystemId(isOpen ? '' : sys.id)}
                    className="ui-card w-full p-2.5 text-left flex items-center gap-2 cursor-pointer transition-colors"
                    style={hasSelected ? { borderColor: 'var(--accent)', background: 'var(--accent-soft)' } : undefined}
                    aria-expanded={isOpen}
                  >
                    <ChevronRight className="w-4 h-4 shrink-0 transition-transform" style={{ color: 'var(--text-3)', transform: isOpen ? 'rotate(90deg)' : undefined }} />
                    <span className="text-[13px] font-medium flex-1 min-w-0 truncate" title={`ATA ${sys.chapters.join(', ')}`}>{sys.name}</span>
                    {hasSelected && <span className="text-[12px] truncate max-w-[45%]" style={{ color: 'var(--accent-text)' }}>{selectedFault!.name}</span>}
                    <span className="num text-[12px] shrink-0" style={{ color: 'var(--text-3)' }}>{faults.length}</span>
                  </button>
                  {isOpen && <div className="pl-2">{faults.map(f => renderFaultRow(m, f))}</div>}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {selectedFault && m.airfieldMode !== 'VDNKH' && (
        <label className="flex items-start gap-2.5 ui-card p-2.5 cursor-pointer">
          <input type="checkbox" className="mt-0.5" checked={needPart} onChange={e => setNeedPartChoice(e.target.checked)} />
          <span className="text-[12.5px] leading-snug">
            <span className="font-medium">Нужна деталь со склада ЗИП</span>
            <span className="block" style={{ color: 'var(--text-3)' }}>
              {partName}{defaultPartName ? ' — обычно нужна при этой неисправности' : ''}
              {(m.couriers?.length ?? 0) > 0 && <span className="block num">Свободно на складах: {stockLine(m.partsStock, partName)}</span>}
            </span>
          </span>
        </label>
      )}

      {selectedFault?.tool && m.airfieldMode !== 'VDNKH' && (
        <div className="ui-card p-2.5 text-[12.5px] leading-snug">
          <span className="font-medium">Комплект оснастки со склада ЗИП</span>
          <span className="block" style={{ color: 'var(--text-3)' }}>
            {selectedFault.tool.name} — выдаётся под работу и возвращается на склад
            {(m.couriers?.length ?? 0) > 0 && <span className="block num">Свободно на складах: {stockLine(m.partsStock, selectedFault.tool.name)}</span>}
          </span>
        </div>
      )}

      {selectedFault && m.role !== 'DISPATCHER' && (
        <label
          className="flex items-start gap-2.5 ui-card p-2.5 cursor-pointer"
          style={aog ? { borderColor: 'var(--danger)' } : undefined}
          title="Функция только для демо: в реальной эксплуатации статус AOG строго регламентирован"
        >
          <input type="checkbox" className="mt-0.5" checked={aog} onChange={e => setAog(e.target.checked)} />
          <span className="text-[12.5px] leading-snug">
            <span className="font-medium flex items-center gap-1.5">
              <span>AOG</span>
              <span className="ui-tag ui-tag-warn text-[10px]">только демо</span>
            </span>
            <span className="block" style={{ color: 'var(--text-3)' }}>
              Вызов получит высший приоритет и тревогу (демо-функция: в реальной эксплуатации произвольная установка AOG запрещена).
            </span>
          </span>
        </label>
      )}

      {selectedFault && (
        <section>
          <div className="ui-label mb-1.5">Предложение системы</div>
          <div className="ui-card p-3 space-y-2" style={{ borderColor: previewCrew.length === 0 ? 'var(--warn)' : previewWithinSla ? 'var(--ok)' : 'var(--danger)' }}>
            {previewCrew.length > 0 ? (
              <>
                {previewCrew.map(m => (
                  <div key={m.workerId} className="flex items-center gap-2">
                    <span className="ui-tag ui-tag-accent num">{m.categoryCode}</span>
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-medium truncate">{m.workerName}</div>
                      <div className="flex items-center gap-1 text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                        <VehicleIcon member={m} />
                        <span className="truncate">{cleanLabel(m.vehicleLabel)} · {Math.round(m.distanceMeters)} м</span>
                      </div>
                    </div>
                    <span className="num text-[13px] font-semibold" style={{ color: m.etaMinutes <= slaLimit() ? 'var(--text)' : 'var(--danger)' }}>{fmtMin(m.etaMinutes)}</span>
                  </div>
                ))}
                {preview?.partPlan && (
                  <div className="pt-2 border-t text-[12px] leading-snug" style={{ borderColor: 'var(--border)', color: 'var(--text-2)' }}>
                    <span className="font-medium" style={{ color: 'var(--text)' }}>
                      Деталь: {preview.partPlan.mode === 'COURIER' ? `${preview.partPlan.courierLabel}, у борта через ${fmtMin(preview.partPlan.partEtaMin)}`
                        : preview.partPlan.mode === 'VIA_STORE' ? `${preview.partPlan.carrierName} через склад ЗИП ${preview.partPlan.storeLabel}`
                        : preview.partPlan.mode === 'QUEUED' ? `первый свободный шаттл, ориентир ${fmtMin(preview.partPlan.partEtaMin)}`
                        : preview.partPlan.mode === 'ORDER' ? `нет на складах, поставка ${fmtMin(preview.partPlan.partEtaMin)}`
                        : 'маршрута к складу нет'}
                    </span>
                    <span className="block" style={{ color: 'var(--text-3)' }}>Готовность к работам {fmtMin(preview.partPlan.readyEtaMin)}{preview.partPlan.alternativeEtaMin != null ? ` (другой вариант — ${fmtMin(preview.partPlan.alternativeEtaMin)})` : ''}</span>
                  </div>
                )}
                <div className="pt-2 border-t flex items-center justify-between text-[12.5px]" style={{ borderColor: 'var(--border)' }}>
                  <span style={{ color: 'var(--text-2)' }}>Прибытие бригады</span>
                  <span className="num font-semibold" style={{ color: previewWithinSla ? 'var(--ok)' : 'var(--danger)' }}>
                    {fmtMin(previewEta)} · {previewWithinSla ? 'в регламенте' : `сверх ${slaLimit()} мин`}
                  </span>
                </div>
              </>
            ) : (
              <div className="flex items-start gap-2 text-[12.5px] leading-snug" style={{ color: 'var(--warn)' }}>
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
                <span>{cleanLabel(preview?.waitingReason || 'Нет свободных специалистов.')} Вызов встанет в очередь.</span>
              </div>
            )}
          </div>

          {m.dispatchMode === 'AUTO' && candidates.length > 1 && (
            <details className="ui-card mt-2">
              <summary className="cursor-pointer px-3 py-2 text-[12.5px]" style={{ color: 'var(--text-2)' }}>Свободны с допуском ({candidates.length}) · по времени</summary>
              <div className="px-3 pb-2 pt-2 border-t space-y-1" style={{ borderColor: 'var(--border)' }}>
                {candidates.map(c => {
                  const active = picked ? c.workerId === picked.workerId : c.workerId === recommendedId;
                  const row = (
                    <>
                      <span className="ui-tag num">{c.categoryCode}</span>
                      <span className="flex-1 min-w-0 truncate text-left" style={{ color: 'var(--text)' }}>{c.workerName}{c.workerId === recommendedId ? ' · предложен' : ''}</span>
                      <span className="truncate text-[11.5px]" style={{ color: 'var(--text-3)', maxWidth: 90 }}>{cleanLabel(c.vehicleLabel)}</span>
                      <span className="num font-semibold shrink-0" style={{ color: c.etaMinutes <= slaLimit() ? 'var(--text)' : 'var(--danger)' }}>{fmtMin(c.etaMinutes)}</span>
                    </>
                  );
                  return can(role, 'MANUAL_ASSIGN') ? (
                    <button key={c.workerId} type="button" className="w-full flex items-center gap-2 text-[12px] rounded-md px-1.5 py-1 hover:bg-[var(--surface-2)]" style={active ? { background: 'var(--accent-soft)' } : undefined} aria-pressed={active} onClick={() => setPick({ workerId: c.workerId, reason: pick?.reason ?? '' })}>{row}</button>
                  ) : (
                    <div key={c.workerId} className="flex items-center gap-2 text-[12px] px-1.5 py-1">{row}</div>
                  );
                })}
                {!can(role, 'MANUAL_ASSIGN') && <div className="text-[11.5px] pt-1" style={{ color: 'var(--text-3)' }}>{deniedReason(role, 'MANUAL_ASSIGN')}</div>}
                {picked && (
                  <label className="block pt-1.5">
                    <span className="ui-label">Почему не предложенный (в журнал)</span>
                    <input className="ui-input mt-1 w-full" value={pick!.reason} maxLength={200} onChange={e => setPick({ workerId: picked.workerId, reason: e.target.value })} placeholder="Например: знает этот борт, уже на смежной стоянке" autoFocus />
                  </label>
                )}
              </div>
            </details>
          )}

          {m.dispatchMode === 'AUTO' && (
            <AssignmentTable rows={assignmentRows(candidates ?? [], recommendedId, slaLimit(), explanation)} />
          )}

          {m.dispatchMode === 'AUTO' && explanation && (
            <div className="mt-2 space-y-1.5">
              {([
                { key: 'rejected' as const, title: 'Нет допуска (ФАП-147 / ФАП-285)', count: explanation.rejected.filter(r => r.code !== 'WRONG_CATEGORY').length },
                { key: 'busy' as const, title: 'Заняты, допуск есть', count: explanation.busyQualified.length },
                { key: 'off' as const, title: 'Недоступны', count: explanation.offDuty.length }
              ]).map(group => (
                <div key={group.key} className="ui-card">
                  <button
                    className="w-full flex items-center justify-between px-3 py-2 text-[12.5px] cursor-pointer"
                    style={{ color: group.count > 0 ? 'var(--text-2)' : 'var(--text-3)' }}
                    onClick={() => setExplainOpen(o => ({ ...o, [group.key]: !o[group.key] }))}
                    aria-expanded={explainOpen[group.key]}
                    disabled={group.count === 0}
                  >
                    <span>{group.title} ({group.count})</span>
                    <ChevronDown className={`w-3.5 h-3.5 transition-transform ${explainOpen[group.key] ? 'rotate-180' : ''}`} />
                  </button>
                  {explainOpen[group.key] && group.count > 0 && (
                    <div className="px-3 pb-2 space-y-1.5 border-t pt-2" style={{ borderColor: 'var(--border)' }}>
                      {group.key === 'rejected' && explanation.rejected.filter(r => r.code !== 'WRONG_CATEGORY').map(r => (
                        <div key={r.workerId} className="flex items-start gap-2 text-[12px]">
                          <span className="ui-tag num">{licenseMark(r.categoryCode)}</span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate" style={{ color: 'var(--text)' }}>{r.workerName}</div>
                            <div style={{ color: r.code === 'EXPIRED' ? 'var(--warn)' : 'var(--text-3)' }}>{r.reason}</div>
                          </div>
                        </div>
                      ))}
                      {group.key === 'rejected' && (
                        <div className="text-[11.5px]" style={{ color: 'var(--text-3)' }}>
                          Ещё {explanation.rejected.filter(r => r.code === 'WRONG_CATEGORY').length} специалистов другой категории ФАП-147 — не рассматриваются.
                        </div>
                      )}
                      {group.key === 'busy' && explanation.busyQualified.map(b => (
                        <div key={b.workerId} className="flex items-start gap-2 text-[12px]">
                          <span className="ui-tag num">{licenseMark(b.categoryCode)}</span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate" style={{ color: 'var(--text)' }}>{b.workerName}</div>
                            <div style={{ color: 'var(--text-3)' }}>
                              {b.standLabel ? `${b.standLabel} · ` : ''}
                              {b.busyUntilSimSec !== undefined
                                ? `освободится ≈ ${formatSimClock(b.busyUntilSimSec)} (по окончании работ)`
                                : 'время освобождения неизвестно'}
                            </div>
                          </div>
                        </div>
                      ))}
                      {group.key === 'off' && explanation.offDuty.map(o => (
                        <div key={o.workerId} className="flex items-start gap-2 text-[12px]">
                          <span className="ui-tag num">{o.categoryCode}</span>
                          <div className="min-w-0 flex-1">
                            <div className="truncate" style={{ color: 'var(--text)' }}>{o.workerName}</div>
                            <div style={{ color: 'var(--text-3)' }}>{o.offShift ? 'не на смене' : `недоступен до ${formatSimClock(o.unavailableUntilSimSec)}`}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
