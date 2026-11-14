/**
 * Единая точка экспорта компонентов интерфейса диспетчера ОТО.
 *
 * - Header, RightPanel — рабочее место диспетчера: время, сценарии, вызовы, смена
 * - CanvasMap — интерактивная карта перрона
 * - EngineerPhone — экран сотрудника: уведомление о вызове и подтверждение выезда
 * - AnalyticsModal — контрольные тесты, сравнение стратегий, экономика
 * - TechLogModal — журнал ТО смены: записи по вызовам и допуск к эксплуатации (CRS)
 * - ShiftConfigModal, WorkerCard, SlaConfirmModal — настройка смены и подтверждения
 * - LocationBuilderWorkspace — редактор собственного полигона
 */

export { Header } from './Header';
export { CanvasMap } from './CanvasMap';
export { RightPanel } from './RightPanel';
export type { PanelTab } from './RightPanel';
export { EngineerPhone } from './EngineerPhone';
export { SlaConfirmModal } from './SlaConfirmModal';
export { ScenarioConfirmModal } from './ScenarioConfirmModal';
export { ShiftConfigModal } from './ShiftConfigModal';
export { RegulationModal } from './RegulationModal';
export { AnalyticsModal } from './AnalyticsModal';
export { TimelineModal } from './TimelineModal';
export { TechLogModal } from './TechLogModal';
export { WorkerCard } from './WorkerCard';
export { CoveragePanel } from './CoveragePanel';
export { VoiceDispatchWidget } from './VoiceDispatchWidget';
export { WelcomeBlueprintModal } from './WelcomeBlueprintModal';
export { ContestModal } from './ContestModal';

