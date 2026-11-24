/**
 * ============================================================================
 * ANDROID-ПРИЛОЖЕНИЕ ИНЖЕНЕРА (android/, `npm run build:apk`)
 * ----------------------------------------------------------------------------
 * APK — WebView со страницей `#/engineer`. Оболочка добавляет объект
 * `window.LineOpsNative`: через него страница сообщает о входе в смену и о
 * новых вызовах, а телефон показывает уведомление с вибрацией даже при
 * погашенном экране. В обычном браузере объекта нет, и функции ниже ничего
 * не делают.
 * ============================================================================
 */
import { CrewNotification } from '../types';
import { notifyDesktop } from './desktop';

interface NativeApi {
  shift(active: boolean, title: string): void;
  call(id: string, title: string, text: string, aog: boolean): void;
  clearCall(): void;
  chatNotice?(id: string, title: string, text: string): void;
  speak?(text: string): void;
  playEasterEgg?(): void;
}

function api(): NativeApi | null {
  if (typeof window === 'undefined') return null;
  return (window as unknown as { LineOpsNative?: NativeApi }).LineOpsNative ?? null;
}

/** Страница открыта в Android-приложении LineOps */
export function isNativeApp(): boolean {
  return api() !== null;
}

/** Вошёл в смену (title — «Имя · категория») или вышел из неё */
export function nativeShift(active: boolean, title = ''): void {
  try { api()?.shift(active, title); } catch { /* оболочка без метода */ }
}

/** Текст уведомления о вызове: заголовок и строка с бортом, неисправностью и временем в пути */
export function callNotificationText(n: Pick<CrewNotification, 'priority' | 'standLabel' | 'aircraftType' | 'defectLabel' | 'etaMinutes' | 'vehicleLabel'>): { title: string; text: string } {
  const title = `${n.priority === 'AOG' ? 'AOG · ' : n.priority === 'URGENT' ? 'Срочно · ' : ''}Вызов на стоянку ${n.standLabel}`;
  const text = [n.aircraftType, n.defectLabel, `${Math.max(1, Math.round(n.etaMinutes))} мин в пути`, n.vehicleLabel].filter(Boolean).join(' · ');
  return { title, text };
}

/** Текст уведомления о снятии вызова диспетчером (отмена вызова или снятие с него): почему и что делать */
export function cancelNotificationText(n: Pick<CrewNotification, 'standLabel' | 'closeReason'>, returning = true): { title: string; text: string } {
  return {
    title: `Вызов на стоянку ${n.standLabel} снят диспетчером`,
    text: [n.closeReason ? `Причина: ${n.closeReason}` : '', returning ? 'Возвращайтесь на базу' : ''].filter(Boolean).join('. ') || 'Дальнейших действий не требуется'
  };
}

/** Разовое уведомление с вибрацией (не тревога): например, отмена вызова */
export function nativeNotice(id: string, title: string, text: string): void {
  try { api()?.call(id, title, text, false); } catch { /* оболочка без метода */ }
  notifyDesktop(title, text, { urgency: 'normal' });
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate([150, 80, 150]); } catch {}
  }
}

/** Минималистичное уведомление о сообщении в LineTime на телефоне инженера */
export function nativeChatNotice(id: string, title: string, text: string): void {
  try { api()?.chatNotice?.(id, title, text); } catch { /* оболочка без метода */ }
  notifyDesktop(title, text, { urgency: 'low' });
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try { navigator.vibrate([100]); } catch {}
  }
}

/** Вызов ждёт ответа (уведомление) или ответа больше не ждёт (null — убрать) */
export function nativeCall(n: CrewNotification | null | undefined): void {
  const a = api();
  if (a) {
    try {
      if (!n) { a.clearCall(); return; }
      const { title, text } = callNotificationText(n);
      a.call(n.id, title, text, n.priority === 'AOG');
    } catch { /* оболочка без метода */ }
  }
  if (n) {
    const { title, text } = callNotificationText(n);
    notifyDesktop(title, text, { urgency: n.priority === 'AOG' ? 'critical' : 'normal' });
    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      try {
        navigator.vibrate(n.priority === 'AOG' ? [500, 200, 500, 200, 500] : [250, 100, 250, 100, 400]);
      } catch { /* Vibration API optional */ }
    }
  }
}

/** ЧС: тревожное уведомление (как AOG) тем, кто в зоне; вне зоны — разовое предупреждение */
export function nativeEmergency(e: { id: string; label: string; reason?: string; zoneText: string; affected: boolean; shelterLabel: string }): void {
  const a = api();
  if (a) {
    try {
      if (e.affected) a.call(`emergency-${e.id}`, `ЧС: ${e.label}`, [`Немедленно в укрытие ${e.shelterLabel}`, e.reason].filter(Boolean).join(' · '), true);
      else a.call(`emergency-${e.id}`, `ЧС: ${e.label}`, `Зона: ${e.zoneText}. Вы вне зоны — не входите в неё`, false);
    } catch { /* оболочка без метода */ }
  }
  const title = `ЧС: ${e.label}`;
  const text = e.affected
    ? [`Немедленно в укрытие ${e.shelterLabel}`, e.reason].filter(Boolean).join(' · ')
    : `Зона: ${e.zoneText}. Вы вне зоны — не входите в неё`;
  notifyDesktop(title, text, { urgency: 'critical' });
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate([500, 150, 500, 150, 500]);
    } catch {}
  }
}

/** Озвучка навигационной подсказки через нативный TextToSpeech */
export function nativeSpeak(text: string): boolean {
  try {
    const a = api();
    if (a && typeof a.speak === 'function') {
      a.speak(text);
      return true;
    }
  } catch {}
  return false;
}

/** Воспроизведение звука пасхалки на максимальной громкости через Android MediaPlayer */
export function nativePlayEasterEgg(): boolean {
  try {
    const a = api();
    if (a && typeof a.playEasterEgg === 'function') {
      a.playEasterEgg();
      return true;
    }
  } catch {}
  return false;
}
