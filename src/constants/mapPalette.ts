/**
 * ============================================================================
 * ЦВЕТА СОСТОЯНИЙ НА КАРТЕ (MAP PALETTE)
 * ----------------------------------------------------------------------------
 * У каждого цвета один смысл — на проекторе диспетчер различает состояние
 * боковым зрением, без легенды:
 *   зелёный — свободен, жёлтый — ждём ответа, голубой — едет на вызов,
 *   фиолетовый — работает у борта, красный — AOG, серый — возвращается,
 *   малиновый — шаттл ЗИП.
 * Инфраструктура (дороги, терминалы, автопарки) — нейтральная, чтобы не спорить
 * с состояниями. Те же значения заданы CSS-переменными --st-* в index.css.
 * ============================================================================
 */
import type { ThemeMode } from '../types';

export interface StatusColors {
  free: string;
  awaiting: string;
  transit: string;
  working: string;
  aog: string;
  returning: string;
  parts: string;
}

export const STATUS_COLORS: Record<ThemeMode, StatusColors> = {
  dark: {
    free: '#22c55e',
    awaiting: '#facc15',
    transit: '#38bdf8',
    working: '#a78bfa',
    aog: '#ef4444',
    returning: '#94a3b8',
    parts: '#e879f9'
  },
  light: {
    free: '#16a34a',
    awaiting: '#ca8a04',
    transit: '#0284c7',
    working: '#7c3aed',
    aog: '#dc2626',
    returning: '#64748b',
    parts: '#c026d3'
  }
};

/** Подписи легенды в порядке важности */
export const STATUS_LEGEND: { key: keyof StatusColors; label: string; square?: boolean }[] = [
  { key: 'free', label: 'Свободен' },
  { key: 'awaiting', label: 'Ждёт ответа' },
  { key: 'transit', label: 'В пути на вызов' },
  { key: 'working', label: 'Работает у борта' },
  { key: 'aog', label: 'AOG — борт не может вылететь' },
  { key: 'returning', label: 'Возвращается' },
  { key: 'parts', label: 'Шаттл с запчастями', square: true }
];
