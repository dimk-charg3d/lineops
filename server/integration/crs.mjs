import { createHash } from 'node:crypto';

export function certifierOf(t, crew) {
  if (!crew || crew.length === 0) return null;
  const rank = { B1: 0, B2: 0, A: 1 };
  return crew.find(m => (m.categoryCode ?? m.category) === t.categoryCode)
    ?? [...crew].sort((a, b) => (rank[a.categoryCode ?? a.category] ?? 9) - (rank[b.categoryCode ?? b.category] ?? 9))[0];
}

export function buildCrs(t, state, clock) {
  if (t.status !== 'COMPLETED') return null;
  const cert = certifierOf(t, t.crew);
  if (!cert) return null;

  const standClean = String(t.standLabel ?? t.standId ?? '').replace(/^Стоянка\s*/i, '').trim() || t.standId;
  const completedSim = t.completedAtSimSec ?? t.closedAtSimSec ?? state.simClockSec ?? 0;
  const lead = state.shiftOperators?.shiftLead ?? { name: 'Фастовец Д.Н.', tabNo: '0001', roleTitle: 'Начальник смены' };
  const disp = state.shiftOperators?.dispatcher ?? { name: 'Соколов Д.А.', tabNo: '0142', roleTitle: 'Диспетчер ОТО' };
  const crewTabNos = t.crew.map(m => m.workerId).join(',');

  const seed = `${t.id}:${t.tailNumber || t.standId}:${standClean}:${crewTabNos}:${lead.tabNo}:${disp.tabNo}:${completedSim}`;
  const fullHash = createHash('sha256').update(seed).digest('hex').toUpperCase();
  const hash = fullHash.slice(0, 8);
  const code = `CRS-SVO-${standClean}-${t.id}-${hash.slice(0, 6)}`;

  const text = t.closure === 'DEFERRED'
    ? `ВС допущено к эксплуатации с отложенным дефектом по MEL ${t.mel ?? ''}`.trim()
    : t.closure === 'NO_FAULT'
    ? 'Осмотр выполнен, дефект не подтвердился, ВС допущено к эксплуатации'
    : 'Работы по оперативному ТО выполнены в полном объёме, ВС допущено к эксплуатации (CRS)';

  const numberOf = id => state.workers?.find(w => w.id === id)?.employeeNumber;

  return {
    code,
    hash,
    releasedAt: clock ? clock.iso(completedSim) : new Date(completedSim * 1000).toISOString(),
    closure: t.closure ?? 'RECTIFIED',
    text,
    certifier: {
      workerId: cert.workerId,
      name: cert.workerName ?? cert.name,
      category: cert.categoryCode ?? cert.category,
      ...(numberOf(cert.workerId) ? { employeeNumber: numberOf(cert.workerId) } : {})
    },
    shiftLead: {
      name: lead.shortName ?? lead.name,
      tabNo: lead.tabNo
    },
    dispatcher: {
      name: disp.shortName ?? disp.name,
      tabNo: disp.tabNo
    }
  };
}
