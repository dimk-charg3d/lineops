import { describe, it, expect, afterEach } from 'vitest';
import http from 'node:http';
import { startRelay } from './relay.mjs';
import { NetManager } from '../../src/services/net';
import { formatLink, newPsk } from '../../src/lineproxy/protocol';

const cleanups = [];
afterEach(async () => { while (cleanups.length) await cleanups.pop()(); });

const fakeServer = async tag => {
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(req.url === '/api/health' ? { ok: true, tag } : { tag, url: req.url }));
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  cleanups.push(() => new Promise(r => { server.close(() => r()); server.closeAllConnections?.(); }));
  return { port: server.address().port, url: `http://127.0.0.1:${server.address().port}/`, stop: () => new Promise(r => { server.close(() => r()); server.closeAllConnections?.(); }) };
};

const memory = () => { const m = new Map(); return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), raw: m }; };

const withRelay = async (upstream) => {
  const psk = newPsk();
  const relay = await startRelay({ port: 0, host: '127.0.0.1', keys: [{ name: 't', psk }], upstreams: [upstream] });
  cleanups.push(() => relay.close());
  return formatLink({ host: '127.0.0.1', port: relay.port, tls: false, key: psk, name: 'Узел' });
};

describe('маршруты приложения (NetManager)', () => {
  it('без маршрутов всё идёт по адресу страницы, как раньше', async () => {
    const calls = [];
    const net = new NetManager(memory(), async url => { calls.push(String(url)); return new Response('{}'); });
    expect(net.hasRoutes()).toBe(false);
    await net.fetch('api/health');
    expect(calls).toEqual(['http://localhost/api/health']);
  });

  it('авто: мёртвый прямой адрес пропускается, берётся живой узел, запрос идёт через туннель', async () => {
    const up = await fakeServer('смена');
    const link = await withRelay(up.url);
    const net = new NetManager(memory());
    const dead = net.addDirect('Локалка', 'http://127.0.0.1:9/'); // порт, на котором никого нет
    const relay = net.addLink(link);
    await net.checkAll();
    expect(net.statusOf(dead.id).state).toBe('down');
    expect(net.statusOf(relay.id)).toMatchObject({ state: 'ok' });
    expect(net.active?.id).toBe(relay.id);
    const res = await net.fetch('api/echo?a=1');
    expect(await res.json()).toEqual({ tag: 'смена', url: '/api/echo?a=1' });
  }, 20000);

  it('порядок списка — приоритет: живой верхний маршрут выигрывает у нижнего', async () => {
    const a = await fakeServer('A');
    const up = await fakeServer('B');
    const link = await withRelay(up.url);
    const net = new NetManager(memory());
    const direct = net.addDirect('Прямой', a.url);
    const relay = net.addLink(link);
    await net.checkAll();
    expect(net.active?.id).toBe(direct.id);
    expect((await (await net.fetch('api/x')).json()).tag).toBe('A');
    net.move(relay.id, -1);
    net.setMode('auto');
    await net.checkAll();
    expect(net.active?.id).toBe(relay.id);
  }, 20000);

  it('сбой посреди работы: запрос сам повторяется на следующем живом маршруте, вход и токен не трогаются', async () => {
    const a = await fakeServer('A');
    const b = await fakeServer('B');
    const net = new NetManager(memory());
    net.addDirect('Первый', a.url);
    net.addDirect('Второй', b.url);
    expect((await (await net.fetch('api/x')).json()).tag).toBe('A');
    await a.stop();
    expect((await (await net.fetch('api/x')).json()).tag).toBe('B');
    expect(net.active?.name).toBe('Второй');
  }, 20000);

  it('после сбоя телефон сам возвращается на маршрут выше, когда тот оживает', async () => {
    const a = await fakeServer('A');
    const b = await fakeServer('B');
    const net = new NetManager(memory());
    net.addDirect('Первый', a.url);
    net.addDirect('Второй', b.url);
    expect((await (await net.fetch('api/x')).json()).tag).toBe('A');
    await a.stop();
    expect((await (await net.fetch('api/x')).json()).tag).toBe('B');
    // первый ожил на том же порту
    const again = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify(req.url === '/api/health' ? { ok: true } : { tag: 'A' })); });
    await new Promise(r => again.listen(a.port, '127.0.0.1', r));
    cleanups.push(() => new Promise(r => { again.close(() => r()); again.closeAllConnections?.(); }));
    net.lastCheckAt = 0; // прошло больше 30 с с прошлой проверки
    await net.fetch('api/x'); // этот запрос ещё по второму, проверка идёт в фоне
    await net.checking;
    expect(net.active?.name).toBe('Первый');
    expect((await (await net.fetch('api/x')).json()).tag).toBe('A');
  }, 20000);

  it('маршруты из коробки: запасной с enabled: false лежит в списке выключенным', async () => {
    const link = formatLink({ host: '203.0.113.9', port: 8443, tls: false, key: newPsk(), name: 'VPS' });
    const body = { endpoints: [{ name: 'Ноутбук', url: 'http://192.168.0.5:8091/' }, { name: 'Прод', link, enabled: false }] };
    const net = new NetManager(memory(), async url => (String(url).endsWith('endpoints.json') ? new Response(JSON.stringify(body)) : new Response('{}', { status: 500 })));
    expect(await net.seedDefaults()).toBe(true);
    expect(net.config.endpoints.map(e => [e.name, e.enabled])).toEqual([['Ноутбук', true], ['Прод', false]]);
  });

  it('один обрыв сокета не уводит с маршрута, второй за минуту — уводит', async () => {
    const a = await fakeServer('A');
    const b = await fakeServer('B');
    const net = new NetManager(memory());
    net.addDirect('Первый', a.url);
    net.addDirect('Второй', b.url);
    await net.checkAll();
    net.reportSocketFailure();
    await net.checking;
    expect(net.active?.name).toBe('Первый');
    await a.stop();
    net.reportSocketFailure();
    await net.checking;
    expect(net.active?.name).toBe('Второй');
  }, 20000);

  it('закреплённый маршрут не подменяется: если он мёртв, запрос честно падает', async () => {
    const b = await fakeServer('B');
    const net = new NetManager(memory());
    const dead = net.addDirect('Мёртвый', 'http://127.0.0.1:9/');
    net.addDirect('Живой', b.url);
    net.setMode('pinned', dead.id);
    await expect(net.fetch('api/x')).rejects.toThrow();
  }, 20000);

  it('настройки переживают перезапуск; ввод проверяется с понятными ошибками', () => {
    const store = memory();
    const net = new NetManager(store);
    net.addDirect('Дом', 'http://192.168.0.5:8091');
    net.addAny(formatLink({ host: '203.0.113.9', port: 8443, tls: false, key: newPsk(), name: 'VPS' }));
    net.setMode('pinned', net.config.endpoints[1].id);
    const again = new NetManager(store);
    expect(again.config.endpoints.map(e => [e.name, e.kind])).toEqual([['Дом', 'direct'], ['VPS', 'lineproxy']]);
    expect(again.config.endpoints[0].url).toBe('http://192.168.0.5:8091/'); // слэш добавлен
    expect(again.config.mode).toBe('pinned');
    expect(() => again.addAny('lineproxy://1.2.3.4:80')).toThrow(/ключ/);
    expect(() => again.addAny('привет')).toThrow(/адрес/);
    expect(() => again.addAny('ftp://x.y/')).toThrow(/http/);
    again.remove(again.config.endpoints[1].id);
    expect(again.config.pinnedId).toBeNull();
    expect(new NetManager(store).config.endpoints).toHaveLength(1);
  });

  it('повреждённые настройки не ломают приложение', () => {
    const store = memory();
    store.setItem('lineops.net.v1', '{не json');
    expect(new NetManager(store).config.endpoints).toEqual([]);
  });
});
