/**
 * Кадр карты: всё, что общее у слоёв, — контекст в логических координатах сцены, цвета,
 * масштаб, время кадра и видимая область. Слои получают кадр и рисуют свою часть.
 */
import type { ThemeMode } from '../types/index';
import type { StatusColors } from '../constants/mapPalette';
import { MapScene, markerDensity } from '../services/mapScene';
import type { MapTheme } from './theme';

export interface Frame {
  ctx: CanvasRenderingContext2D;
  T: MapTheme;
  C: StatusColors;
  theme: ThemeMode;
  scene: MapScene;
  /** Масштаб вида */
  zs: number;
  /** Густота значков: на карте с сотнями стоянок они мельче */
  md: number;
  /** Масштаб маркеров с учётом приближения и густоты */
  mk: number;
  /** Размер, который на настоящем аэродроме держит экранную величину, а не растёт с картой */
  ks: (base: number, screen: number) => number;
  /** Время кадра (performance.now) и сдвиг бегущих штрихов */
  now: number;
  dashOffset: number;
  pctToLogical: (pctX: number, pctY: number) => { x: number; y: number };
  /** Точка (с запасом m) попадает в видимую часть карты */
  inView: (x: number, y: number, m: number) => boolean;
}

/** Масштаб значков баз: сжимаются вместе с плотностью стоянок; на настоящем аэродроме — вдвое меньше обычного */
export const facilityScale = (scene: MapScene) => (scene.marked ? 0.5 : Math.max(0.45, markerDensity(scene.k)));

/** Запас неподвижного слоя за краем экрана, CSS px: на столько карту можно сдвинуть без перерисовки */
export const STATIC_PAD = 320;

/** Масштаб маркеров и плашек: на экране остаются читаемыми при любом приближении */
export const markerScale = (zoom: number) => Math.max(0.75, Math.min(1.8, 1.1 / zoom));
