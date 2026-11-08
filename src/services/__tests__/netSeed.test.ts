/** Маршруты «из коробки»: новый маршрут приходит с обновлением приложения и в уже заполненный список */
import { describe, expect, it } from 'vitest';
import { NetManager } from '../net';
import { formatLink, newPsk } from '../../lineproxy/protocol';

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };
const serve = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

describe('маршруты из коробки', () => {
  const key = newPsk();
  const oldLink = formatLink({ host: '203.0.113.7', port: 8443, tls: false, key, name: '' });
  const tlsLink = formatLink({ host: 'charg3d.ru', port: 443, tls: true, key, name: '', path: '/lineops/lp' });

  it('заполненный список получает только новые записи (rev), новый маршрут встаёт первым', async () => {
    const store = memory();
    const v1 = new NetManager(store, serve({ endpoints: [{ name: 'Старый', link: oldLink }] }));
    expect(await v1.seedDefaults()).toBe(true);
    // Пользователь добавил свой маршрут; старый встроенный удалил
    v1.addDirect('Свой', 'http://192.168.0.5:8091/');
    v1.remove(v1.config.endpoints[0].id);

    const v2 = new NetManager(store, serve({ endpoints: [{ name: 'Старый', link: oldLink }, { name: 'Прод · TLS', link: tlsLink, rev: 2, first: true }] }));
    expect(await v2.seedDefaults()).toBe(true);
    expect(v2.config.endpoints.map(e => e.name)).toEqual(['Прод · TLS', 'Свой']);
    // Новая версия переименовала встроенный маршрут — имя обновилось
    const v3 = new NetManager(store, serve({ endpoints: [{ name: 'LineProxy · TLS', link: tlsLink, rev: 2 }] }));
    await v3.seedDefaults();
    expect(v3.config.endpoints[0].name).toBe('LineProxy · TLS');
    // Повторный запуск ничего не добавляет
    expect(await new NetManager(store, serve({ endpoints: [{ name: 'Прод · TLS', link: tlsLink, rev: 2 }] })).seedDefaults()).toBe(false);
  });

  it('прежняя отметка «1» (до версий) — новые записи всё равно приходят, дубли не добавляются', async () => {
    const store = memory();
    store.setItem('lineops.net.seeded', '1');
    const m = new NetManager(store, serve({ endpoints: [] }));
    m.addLink(tlsLink, 'Уже есть');
    const n = new NetManager(store, serve({ endpoints: [{ name: 'Прод · TLS', link: tlsLink, rev: 2 }] }));
    await n.seedDefaults();
    expect(n.config.endpoints).toHaveLength(1);
  });
});
