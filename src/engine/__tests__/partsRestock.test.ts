/**
 * Склады ЗИП не пустеют навсегда: выданное пополняется через срок поставки, а ни одна
 * заявка не ждёт деталь бесконечно (раньше заявка, перешедшая из заказа в очередь на шаттл
 * при свободных шаттлах, ждала вечно, а плановые голодали за потоком срочных).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { ShiftEngine } from '../ShiftEngine';
import { DEFAULT_REGULATION, activateRegulation } from '../../services/regulation';
import { SVO_PARTS_STORES, PART_BY_DEFECT, stockQty, partNorm } from '../../services/partsLogistics';

afterEach(() => activateRegulation(DEFAULT_REGULATION));

const makeEngine = (simSpeed = 20) => {
  let clock = 1_760_000_000_000;
  const engine = new ShiftEngine({ now: () => clock, simSpeed });
  const run = (realSec: number) => { for (let t = 0; t < realSec; t += 0.5) { clock += 500; engine.advance(0.5); } };
  return { engine, run };
};

describe('пополнение складов ЗИП', () => {
  it('остаток ниже нормы — заказ на склад, через срок поставки остаток восстановлен', () => {
    const { engine, run } = makeEngine(5);
    const store = SVO_PARTS_STORES[0].id;
    const part = PART_BY_DEFECT.ATA34;
    engine.dispatch({ type: 'SET_PARTS_STOCK', items: [{ storeId: store, partName: part, qty: 0 }] });
    const norm = partNorm(part, store);
    const st = engine.getState().partsStock!;
    if (norm > 0) {
      expect(st.incoming?.some(d => d.storeId === store && d.partName === part && d.qty === norm)).toBe(true);
      run((DEFAULT_REGULATION.partOrderMin * 60) / 5 + 2);
      expect(stockQty(engine.getState().partsStock, store, part)).toBe(norm);
      expect(engine.getState().partsStock!.incoming?.some(d => d.partName === part && d.storeId === store)).toBe(false);
    } else {
      expect(st.incoming ?? []).toHaveLength(0);
    }
  });

  it('поток вызовов полдня: ни одна заявка не ждёт деталь дольше срока поставки с запасом', () => {
    const { engine, run } = makeEngine();
    engine.dispatch({ type: 'RUN_SCENARIO', scenarioId: 'hellish' });
    const first = new Map<string, number>();
    let worst = 0;
    for (let i = 0; i < 1100; i++) {
      run(2);
      const s = engine.getState();
      for (const t of s.tasks) {
        if (!t.partPlan || t.status === 'COMPLETED' || t.cancelledAtSimSec != null) continue;
        const waiting = (t.status === 'DISPATCHED' || (t.status === 'WORKING' && !t.closure) || (t.status === 'QUEUED' && !!t.partHold)) && !t.partPlan.delivered;
        if (waiting) {
          if (!first.has(t.id)) first.set(t.id, s.simClockSec);
          worst = Math.max(worst, (s.simClockSec - first.get(t.id)!) / 60);
        }
      }
    }
    // Худший случай: заказ (60) или очередь на шаттл со страховкой ручной доставки (план + 60)
    expect(worst).toBeLessThan(DEFAULT_REGULATION.partOrderMin * 3 + 30);
  }, 300_000);
});
