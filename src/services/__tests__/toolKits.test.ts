/**
 * Комплекты оснастки со склада ЗИП: выдаются под работу вместе с деталью или одни,
 * после работ возвращаются на склад (не списываются и не докупаются). Все комплекты
 * выданы — вызов ждёт возврата, а не висит.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { ShiftEngine } from '../../engine/ShiftEngine';
import { SVO_STANDS, DEFECT_TYPES } from '../../constants/index';
import { FAULT_CATALOG, TOOL_KITS, TOOL_NAMES } from '../../constants/faultCatalog';
import { buildCallTask } from '../callFactory';
import { PART_BY_DEFECT, stockQty, toolReserveKey } from '../partsLogistics';
import { DEFAULT_REGULATION, activateRegulation } from '../regulation';
import type { OtoTask } from '../../types/index';

afterEach(() => activateRegulation(DEFAULT_REGULATION));

const engineAt = () => {
  let clock = 1_760_000_000_000;
  const e = new ShiftEngine({ airfieldMode: 'SVO', now: () => clock, simSpeed: 5 });
  // Полный автомат: по умолчанию SEMI ждёт одобрения диспетчера и бригада не назначается
  e.dispatch({ type: 'SET_REGULATION', regulation: { dispatchMode: 'AUTO' } });
  const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.5) { clock += 500; e.advance(0.5); } };
  return { e, run };
};
const STORES = ['AK_4', 'AK_1'];
const KIT = TOOL_KITS.PDL;
const PART = PART_BY_DEFECT.ATA34;
const navCall = (id: string, stand = SVO_STANDS[0]): OtoTask => {
  const d = DEFECT_TYPES.find(x => x.id === 'ATA34')!;
  return {
    id, standId: stand.id, standLabel: `Стоянка ${stand.label}`, aircraftType: stand.aircraftType || 'Airbus A320',
    categoryCode: d.categoryCode, categoryLabel: `ОТО · ${d.name}`, defectLabel: d.name, priority: 'URGENT',
    status: 'QUEUED', crew: [], requiredCrew: d.requiredCrew, arrivedCount: 0, maxEtaMinutes: 12,
    slaLimitMinutes: 15, withinSla: true, createdAt: '', elapsedQueueSec: 0, elapsedWorkSec: 0, targetWorkSec: 40
  } as OtoTask;
};
const setKits = (e: ShiftEngine, qty: [number, number]) =>
  e.dispatch({ type: 'SET_PARTS_STOCK', items: STORES.map((s, i) => ({ storeId: s, partName: KIT, qty: qty[i] })) });
const done = (e: ShiftEngine, id: string) => e.getState().allHistoricalTasks.some(t => t.id === id && t.status === 'COMPLETED');

describe('комплекты оснастки', () => {
  it('в каталоге — у позиций с ручным инструментом; вызов из каталога несёт комплект', () => {
    const withTool = FAULT_CATALOG.filter(f => f.tool);
    expect(withTool.length).toBeGreaterThanOrEqual(15);
    for (const f of withTool) expect(TOOL_NAMES.has(f.tool!.name)).toBe(true);
    const adiru = FAULT_CATALOG.find(f => f.id === 'fault_adiru_drift')!;
    const task = buildCallTask({ id: 'C', stand: SVO_STANDS[0], faultId: adiru.id })!;
    expect(task.tool?.name).toBe(KIT);
    expect(task.part?.name).toBeTruthy();
  });

  it('деталь и комплект с одного склада: в резерве оба; после работ деталь списана, комплект вернулся', () => {
    const { e, run } = engineAt();
    setKits(e, [2, 0]);
    e.dispatch({ type: 'SET_PARTS_STOCK', items: [{ storeId: 'AK_4', partName: PART, qty: 2 }, { storeId: 'AK_1', partName: PART, qty: 0 }] });
    e.dispatch({ type: 'CREATE_CALL', task: navCall('N1') });
    const t = e.getState().tasks.find(x => x.id === 'N1')!;
    expect(t.tool?.name).toBe(KIT);
    expect(t.partPlan).toMatchObject({ storeId: 'AK_4', partName: PART, toolName: KIT });
    const st = e.getState().partsStock!;
    expect(st.reserved.N1).toMatchObject({ partName: PART });
    expect(st.reserved[toolReserveKey('N1')]).toMatchObject({ partName: KIT, tool: true });
    expect(stockQty(st, 'AK_4', KIT)).toBe(1);
    for (let k = 0; k < 200 && !done(e, 'N1'); k++) run(2);
    expect(done(e, 'N1')).toBe(true);
    const after = e.getState().partsStock!;
    expect(stockQty(after, 'AK_4', KIT)).toBe(2);
    expect(after.issued.AK_4?.[PART]).toBe(1);
    expect(after.issued.AK_4?.[KIT]).toBeUndefined();
    // Комплекты не докупаются
    expect((after.incoming ?? []).some(d => d.partName === KIT)).toBe(false);
  }, 120_000);

  it('все комплекты выданы — вызов ждёт возврата, получает комплект, когда первый вызов закрыт', () => {
    const { e, run } = engineAt();
    setKits(e, [1, 0]);
    e.dispatch({ type: 'SET_PARTS_STOCK', items: [{ storeId: 'AK_4', partName: PART, qty: 5 }] });
    e.dispatch({ type: 'CREATE_CALL', task: navCall('K1', SVO_STANDS[0]) });
    e.dispatch({ type: 'CREATE_CALL', task: navCall('K2', SVO_STANDS[6]) });
    const k2 = e.getState().tasks.find(x => x.id === 'K2')!;
    expect(k2.partPlan?.mode).toBe('ORDER');
    expect(k2.partPlan?.explanation).toMatch(/выданы/);
    for (let k = 0; k < 300 && !done(e, 'K1'); k++) run(2);
    expect(done(e, 'K1')).toBe(true);
    // Комплект вернулся — второй вызов его получает, а не ждёт срок поставки
    run(4);
    const k2after = e.getState().tasks.find(x => x.id === 'K2') ?? e.getState().allHistoricalTasks.find(x => x.id === 'K2')!;
    expect(k2after.partPlan?.mode === 'ORDER' && !k2after.partPlan.delivered).toBe(false);
  }, 180_000);
});
