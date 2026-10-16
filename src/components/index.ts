/**
 * Единая точка экспорта компонентов интерфейса диспетчера ОТО.
 *
 * - Header, RightPanel — рабочее место диспетчера: время, сценарии, вызовы, смена
 * - CanvasMap — интерактивная карта перрона
 * - EngineerPhone — экран сотрудника: уведомление о вызове и подтверждение выезда
 * - AnalyticsModal — контрольные тесты, сравнение стратегий, экономика
 * - ShiftConfigModal, WorkerCard, SlaConfirmModal — настройка смены и подтверждения
 * - LocationBuilderWorkspace — редактор собственного полигона
 */

export { Header } from './Header';
export { CanvasMap } from './CanvasMap';
export { RightPanel } from './RightPanel';
export type { PanelTab } from './RightPanel';
export { EngineerPhone } from './EngineerPhone';
export { SlaConfirmModal } from './SlaConfirmModal';
export { ShiftConfigModal } from './ShiftConfigModal';
export { AnalyticsModal } from './AnalyticsModal';
export { TimelineModal } from './TimelineModal';
export { WorkerCard } from './WorkerCard';
export { LocationBuilderWorkspace } from './LocationBuilderWorkspace';
export { CoveragePanel } from './CoveragePanel';
export { VoiceDispatchWidget } from './VoiceDispatchWidget';

