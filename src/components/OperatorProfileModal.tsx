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
import { UserCheck, X } from 'lucide-react';
import {
  OperatorProfile,
  formatShortName,
  validateOperatorName,
  validateTabNo,
  loadStoredOperatorProfile,
  saveStoredOperatorProfile,
  loadStoredPartnerProfile,
  saveStoredPartnerProfile
} from '../services/operatorProfile';

interface OperatorProfileModalProps {
  isOpen: boolean;
  onClose?: () => void;
  onConfirm: (profile: OperatorProfile, partner?: OperatorProfile) => void;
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

  const [withPartner, setWithPartner] = useState(false);
  const [partnerFullName, setPartnerFullName] = useState('');
  const [partnerTabNo, setPartnerTabNo] = useState('');

  // При открытии инициализируем из сохранённого профиля целевой роли
  useEffect(() => {
    if (!isOpen) return;
    const targetRole = initialRole || 'DISPATCHER';
    setRole(targetRole);
    const stored = loadStoredOperatorProfile(targetRole);
    if (stored) {
      setFullName(stored.fullName);
      setTabNo(stored.tabNo);
    } else {
      setFullName('');
      setTabNo('');
    }
    const partner = loadStoredPartnerProfile();
    if (partner) {
      setWithPartner(true);
      setPartnerFullName(partner.fullName);
      setPartnerTabNo(partner.tabNo);
    } else {
      setWithPartner(false);
      setPartnerFullName('');
      setPartnerTabNo('');
    }
  }, [isOpen, initialRole]);

  useEffect(() => {
    if (!isOpen || !allowDismiss) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose?.(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, allowDismiss, onClose]);

  const handleRoleChange = (newRole: 'SHIFT_LEAD' | 'DISPATCHER') => {
    if (newRole === role) return;
    setRole(newRole);
    const stored = loadStoredOperatorProfile(newRole);
    if (stored) {
      setFullName(stored.fullName);
      setTabNo(stored.tabNo);
    } else {
      setFullName('');
      setTabNo('');
    }
  };

  const shortName = useMemo(() => formatShortName(fullName), [fullName]);
  const partnerShortName = useMemo(() => formatShortName(partnerFullName), [partnerFullName]);

  const nameValidation = useMemo(() => validateOperatorName(fullName), [fullName]);
  const tabValidation = useMemo(() => validateTabNo(tabNo), [tabNo]);
  const partnerNameValidation = useMemo(() => withPartner && partnerFullName.trim() ? validateOperatorName(partnerFullName) : { valid: true }, [withPartner, partnerFullName]);
  const partnerTabValidation = useMemo(() => withPartner && partnerTabNo.trim() ? validateTabNo(partnerTabNo) : { valid: true }, [withPartner, partnerTabNo]);

  const isValid = nameValidation.valid && tabValidation.valid &&
    (!withPartner || ((!partnerFullName.trim() || partnerNameValidation.valid) && (!partnerTabNo.trim() || partnerTabValidation.valid)));

  const partnerRole = role === 'SHIFT_LEAD' ? 'DISPATCHER' : 'SHIFT_LEAD';

  const leadName = role === 'SHIFT_LEAD'
    ? shortName
    : (withPartner && partnerShortName ? partnerShortName : '');
  const leadTab = role === 'SHIFT_LEAD'
    ? tabNo
    : (withPartner && partnerTabNo ? partnerTabNo : '');

  const dispName = role === 'DISPATCHER'
    ? shortName
    : (withPartner && partnerShortName ? partnerShortName : '');
  const dispTab = role === 'DISPATCHER'
    ? tabNo
    : (withPartner && partnerTabNo ? partnerTabNo : '');

  const handleSubmit = (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!isValid) return;

    const cleanFullName = nameValidation.normalized || fullName.trim();
    const profile: OperatorProfile = {
      fullName: cleanFullName,
      shortName: shortName || cleanFullName,
      tabNo: tabNo.trim(),
      role
    };

    let partnerProfile: OperatorProfile | undefined = undefined;
    if (withPartner && partnerFullName.trim() && partnerTabNo.trim()) {
      const cleanPartnerName = partnerNameValidation.normalized || partnerFullName.trim();
      partnerProfile = {
        fullName: cleanPartnerName,
        shortName: partnerShortName || cleanPartnerName,
        tabNo: partnerTabNo.trim(),
        role: partnerRole
      };
      saveStoredPartnerProfile(partnerProfile);
    } else {
      saveStoredPartnerProfile(null);
    }

    saveStoredOperatorProfile(profile, shiftCode || undefined);
    onConfirm(profile, partnerProfile);
    onClose?.();
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto"
      style={{ background: 'rgba(0,0,0,0.65)', backdropFilter: 'blur(3px)' }}
      role="dialog"
      aria-modal="true"
      aria-label="Заступление на смену"
      onClick={e => { if (allowDismiss && e.target === e.currentTarget) onClose?.(); }}
    >
      <div
        className="ui-card w-full max-w-lg p-5 space-y-4 shadow-2xl animate-in fade-in zoom-in-95 duration-150 my-auto"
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
                    {shiftCode}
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
          {/* Поля ввода дежурного оператора */}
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
              {fullName.trim().length > 0 && !nameValidation.valid && (
                <div className="text-[11px] mt-1" style={{ color: 'var(--danger)' }}>
                  {nameValidation.error}
                </div>
              )}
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
                placeholder="0001"
                className="ui-input num w-full text-[13.5px] font-semibold"
                required
              />
              {tabNo.trim().length > 0 && !tabValidation.valid && (
                <div className="text-[11px] mt-1" style={{ color: 'var(--danger)' }}>
                  {tabValidation.error}
                </div>
              )}
            </div>
          </div>

          {/* Кнопка отправки */}
          <button
            type="submit"
            disabled={!isValid}
            className="ui-btn ui-btn-primary w-full py-2.5 font-semibold text-[13.5px] flex items-center justify-center gap-2"
          >
            <UserCheck size={16} />
            <span>Сохранить</span>
          </button>
        </form>
      </div>
    </div>
  );
};
