/**
 * ============================================================================
 * МОДАЛЬНОЕ ОКНО ЗАСТУПЛЕНИЯ НА СМЕНУ (OPERATOR PROFILE MODAL)
 * ----------------------------------------------------------------------------
 * Всплывает автоматически при старте новой смены или подключении устройства:
 * оператор указывает свои ФИО, табельный номер и рабочую роль (диспетчер / начальник).
 * Данные вносятся в сертификаты CRS, журнал ТОиР и аудит действий.
 * ============================================================================
 */

import React, { useState, useMemo, useEffect } from 'react';
import { UserCheck, X, Shield, FileCheck2, User } from 'lucide-react';
import {
  OperatorProfile,
  OPERATOR_PRESETS,
  formatShortName,
  loadStoredOperatorProfile,
  saveStoredOperatorProfile
} from '../services/operatorProfile';

interface OperatorProfileModalProps {
  isOpen: boolean;
  onClose?: () => void;
  onConfirm: (profile: OperatorProfile) => void;
  initialRole?: 'SHIFT_LEAD' | 'DISPATCHER';
  shiftCode?: string | null;
  /** Разрешить закрыть без сохранения (если открыто вручную из шапки) */
  allowDismiss?: boolean;
}

export const OperatorProfileModal: React.FC<OperatorProfileModalProps> = ({
  isOpen,
  onClose,
  onConfirm,
  initialRole = 'DISPATCHER',
  shiftCode,
  allowDismiss = true
}) => {
  const [role, setRole] = useState<'SHIFT_LEAD' | 'DISPATCHER'>(initialRole);
  const [fullName, setFullName] = useState('');
  const [tabNo, setTabNo] = useState('');

  // При открытии инициализируем из сохранённого профиля или первого подходящего пресета
  useEffect(() => {
    if (!isOpen) return;
    const stored = loadStoredOperatorProfile();
    if (stored) {
      setFullName(stored.fullName);
      setTabNo(stored.tabNo);
      setRole(stored.role || initialRole);
    } else {
      const defaultPreset = OPERATOR_PRESETS.find(p => p.role === initialRole) || OPERATOR_PRESETS[0];
      if (defaultPreset) {
        setFullName(defaultPreset.fullName);
        setTabNo(defaultPreset.tabNo);
        setRole(defaultPreset.role);
      }
    }
  }, [isOpen, initialRole]);

  const shortName = useMemo(() => formatShortName(fullName), [fullName]);

  const isValid = fullName.trim().split(/\s+/).length >= 2 && tabNo.trim().length > 0;

  const handleSelectPreset = (preset: OperatorProfile) => {
    setFullName(preset.fullName);
    setTabNo(preset.tabNo);
    setRole(preset.role);
  };

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isValid) return;

    const profile: OperatorProfile = {
      fullName: fullName.trim(),
      shortName: shortName || fullName.trim(),
      tabNo: tabNo.trim(),
      role
    };

    saveStoredOperatorProfile(profile, shiftCode || undefined);
    onConfirm(profile);
    onClose?.();
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(3px)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Заступление на смену"
    >
      <div
        className="ui-card w-full max-w-lg p-5 space-y-4 shadow-2xl animate-in fade-in zoom-in-95 duration-150"
        style={{ background: 'var(--surface)', color: 'var(--text)', border: '1px solid var(--border)' }}
      >
        {/* Заголовок */}
        <div className="flex items-start justify-between gap-3 border-b pb-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center gap-2.5">
            <div
              className="w-9 h-9 rounded-md flex items-center justify-center"
              style={{ background: 'var(--accent-glow, rgba(56, 189, 248, 0.15))', color: 'var(--accent)' }}
            >
              <UserCheck size={20} />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-[16px] font-bold leading-tight">Заступление на смену</h2>
                {shiftCode && (
                  <span className="ui-tag num text-[11px] font-semibold" style={{ background: 'var(--surface-2)' }}>
                    Смена {shiftCode}
                  </span>
                )}
              </div>
              <p className="text-[12px] mt-0.5" style={{ color: 'var(--text-3)' }}>
                Идентификация оператора на рабочем месте терминала
              </p>
            </div>
          </div>
          {allowDismiss && onClose && (
            <button
              type="button"
              className="ui-btn ui-btn-icon"
              onClick={onClose}
              aria-label="Закрыть"
            >
              <X size={16} />
            </button>
          )}
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          {/* Роль рабочего места */}
          <div>
            <label className="ui-label block mb-1.5">Рабочее место оператора</label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setRole('DISPATCHER')}
                className={`p-2.5 rounded border text-left flex items-center gap-2.5 transition-colors ${
                  role === 'DISPATCHER'
                    ? 'font-semibold'
                    : 'opacity-70 hover:opacity-100'
                }`}
                style={{
                  background: role === 'DISPATCHER' ? 'var(--accent-glow, rgba(56, 189, 248, 0.12))' : 'var(--surface-2)',
                  borderColor: role === 'DISPATCHER' ? 'var(--accent)' : 'var(--border)'
                }}
              >
                <Shield size={16} style={{ color: role === 'DISPATCHER' ? 'var(--accent)' : 'var(--text-3)' }} />
                <div>
                  <div className="text-[13px] leading-tight">Диспетчер ОТО</div>
                  <div className="text-[11px] opacity-75">Управление сменой и вызовами</div>
                </div>
              </button>

              <button
                type="button"
                onClick={() => setRole('SHIFT_LEAD')}
                className={`p-2.5 rounded border text-left flex items-center gap-2.5 transition-colors ${
                  role === 'SHIFT_LEAD'
                    ? 'font-semibold'
                    : 'opacity-70 hover:opacity-100'
                }`}
                style={{
                  background: role === 'SHIFT_LEAD' ? 'var(--accent-glow, rgba(56, 189, 248, 0.12))' : 'var(--surface-2)',
                  borderColor: role === 'SHIFT_LEAD' ? 'var(--accent)' : 'var(--border)'
                }}
              >
                <User size={16} style={{ color: role === 'SHIFT_LEAD' ? 'var(--accent)' : 'var(--text-3)' }} />
                <div>
                  <div className="text-[13px] leading-tight">Начальник смены ОТО</div>
                  <div className="text-[11px] opacity-75">Кабинет руководителя и аудит</div>
                </div>
              </button>
            </div>
          </div>

          {/* Быстрый выбор из штата ОТО Шереметьево */}
          <div>
            <div className="ui-label block mb-1.5">Быстрый выбор из штата ОТО</div>
            <div className="flex flex-wrap gap-1.5">
              {OPERATOR_PRESETS.map(p => {
                const isSelected = fullName === p.fullName && tabNo === p.tabNo;
                return (
                  <button
                    key={`${p.role}:${p.tabNo}`}
                    type="button"
                    onClick={() => handleSelectPreset(p)}
                    className={`ui-tag text-[12px] py-1 px-2.5 cursor-pointer rounded transition-colors ${
                      isSelected ? 'font-semibold' : 'hover:border-accent'
                    }`}
                    style={{
                      background: isSelected ? 'var(--accent-glow, rgba(56, 189, 248, 0.2))' : 'var(--surface-2)',
                      borderColor: isSelected ? 'var(--accent)' : 'var(--border)',
                      color: isSelected ? 'var(--accent)' : 'var(--text)'
                    }}
                  >
                    {p.shortName} <span className="num opacity-75 text-[11px]">· {p.tabNo}</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Поля ручного ввода */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="sm:col-span-2">
              <label htmlFor="operator-fullname" className="ui-label block mb-1">
                Фамилия Имя Отчество <span style={{ color: 'var(--danger)' }}>*</span>
              </label>
              <input
                id="operator-fullname"
                type="text"
                value={fullName}
                onChange={e => setFullName(e.target.value)}
                placeholder="Фастовец Дмитрий Николаевич"
                className="ui-input w-full text-[13.5px]"
                autoFocus
                required
              />
              <div className="text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>
                В документах и CRS: <span className="font-medium" style={{ color: 'var(--text)' }}>{shortName || '—'}</span>
              </div>
            </div>

            <div>
              <label htmlFor="operator-tabno" className="ui-label block mb-1">
                Табельный № <span style={{ color: 'var(--danger)' }}>*</span>
              </label>
              <input
                id="operator-tabno"
                type="text"
                value={tabNo}
                onChange={e => setTabNo(e.target.value)}
                placeholder="0101"
                className="ui-input num w-full text-[13.5px] font-semibold"
                required
              />
            </div>
          </div>

          {/* Предпросмотр подписи в сертификате CRS */}
          <div
            className="p-3 rounded border text-[12px] space-y-1"
            style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-center gap-1.5 ui-label">
              <FileCheck2 size={13} style={{ color: 'var(--ok)' }} />
              <span>Подпись в сертификате допуска ВС (CRS):</span>
            </div>
            <div className="flex items-baseline justify-between pt-0.5">
              <span style={{ color: 'var(--text-3)' }}>
                {role === 'SHIFT_LEAD' ? '2. НАЧАЛЬНИК СМЕНЫ ОТО' : '3. ДИСПЕТЧЕР ОТО'}:
              </span>
              <span className="font-semibold" style={{ color: 'var(--text)' }}>
                {shortName || '—'}{' '}
                <span className="num font-normal" style={{ color: 'var(--text-3)' }}>
                  (таб. №{tabNo || '—'})
                </span>
              </span>
            </div>
          </div>

          {/* Кнопка отправки */}
          <button
            type="submit"
            disabled={!isValid}
            className="ui-btn ui-btn-primary w-full py-2.5 font-semibold text-[13.5px] flex items-center justify-center gap-2"
          >
            <UserCheck size={16} />
            <span>Заступить на дежурство</span>
          </button>
        </form>
      </div>
    </div>
  );
};
