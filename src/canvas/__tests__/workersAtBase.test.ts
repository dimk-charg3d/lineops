import { describe, expect, it } from 'vitest';
import { workersAtBase } from '../workerLayout';
import type { Worker } from '../../types/index';

const w = (id: string, name: string, categoryCode: string, over: Partial<Worker> = {}) =>
  ({ id, name, categoryCode, baseId: 'PTO', status: 'FREE_STATIONARY', x: 10, y: 10, ...over }) as unknown as Worker;
const bases = new Map([['PTO', { x: 10, y: 10 }]]);

describe('кто сейчас на базе', () => {
  it('только свободные на месте: без ушедших на вызов, снятых со смены и перетащенных; сначала B1 и B2, затем A', () => {
    const list = workersAtBase([
      w('a', 'Авдеев', 'A'),
      w('b', 'Яковлев', 'B1'),
      w('c', 'Белов', 'B1'),
      w('d', 'Гусев', 'B2'),
      w('away', 'Ушёл', 'B1', { status: 'IN_TRANSIT' }),
      w('off', 'Снят', 'B1', { offShift: true }),
      w('drag', 'Перенесён', 'B1', { x: 40 }),
      w('other', 'Чужой', 'B1', { baseId: 'PTO_2' })
    ], 'PTO', bases);
    expect(list.map(x => x.name)).toEqual(['Белов', 'Яковлев', 'Гусев', 'Авдеев']);
  });
});
