import { describe, it, expect } from 'vitest';
import {
  newPsk, startClient, acceptHello, keyIdOf, REC, LpError, MSG, encodeMsg, decodeMsg, formatLink, parseLink, pskToText, pskFromText, MAX_MESSAGE, concat
} from '../protocol';

const te = new TextEncoder();
const td = new TextDecoder();

/** Полное рукопожатие: клиент и узел с одним ключом */
const connect = (psk = newPsk()) => {
  const c = startClient(psk);
  const acc = acceptHello(c.hello, kid => (Buffer.from(kid).equals(Buffer.from(keyIdOf(psk))) ? psk : null));
  if (!acc) throw new Error('узел не принял');
  return { client: c.finish(acc.reply), server: acc.session, psk, hello: c.hello, reply: acc.reply };
};

describe('LineProxy: рукопожатие', () => {
  it('клиент и узел выводят одинаковые ключи: запись читается в обе стороны', () => {
    const { client, server } = connect();
    const up = client.seal(REC.DATA, te.encode('запрос'));
    expect(server.open(up)).toEqual({ type: REC.DATA, payload: te.encode('запрос') });
    const down = server.seal(REC.DATA, te.encode('ответ'));
    expect(td.decode(client.open(down).payload)).toBe('ответ');
  });

  it('узел молчит, если ключ неизвестен или HELLO повреждён: ни ответа, ни подсказки', () => {
    const psk = newPsk();
    const c = startClient(psk);
    expect(acceptHello(c.hello, () => null)).toBeNull();
    // другой ключ с тем же опознавательным знаком — не проходит по HMAC
    expect(acceptHello(c.hello, () => newPsk())).toBeNull();
    const bad = c.hello.slice();
    bad[20] ^= 1;
    expect(acceptHello(bad, () => psk)).toBeNull();
    expect(acceptHello(c.hello.slice(0, 40), () => psk)).toBeNull();
    expect(acceptHello(new Uint8Array(0), () => psk)).toBeNull();
  });

  it('клиент не принимает ответ узла, который не знает ключ (подставной узел)', () => {
    const psk = newPsk();
    const c = startClient(psk);
    const fake = startClient(newPsk()); // чужой ключ
    const acc = acceptHello(fake.hello, () => fake.hello && null);
    expect(acc).toBeNull();
    // узел с другим ключом отвечает на своё приглашение; клиент с чужим ключом это отвергает
    const other = newPsk();
    const c2 = startClient(other);
    const accOther = acceptHello(c2.hello, () => other)!;
    expect(() => c.finish(accOther.reply)).toThrow(LpError);
  });

  it('у каждой сессии свои ключи: запись из одной не читается в другой', () => {
    const psk = newPsk();
    const a = connect(psk), b = connect(psk);
    const frame = a.client.seal(REC.DATA, te.encode('x'));
    expect(() => b.server.open(frame)).toThrow(LpError);
  });

  it('ответ узла нельзя подсунуть другому клиенту (привязан к его HELLO)', () => {
    const psk = newPsk();
    const c1 = startClient(psk), c2 = startClient(psk);
    const acc1 = acceptHello(c1.hello, () => psk)!;
    expect(() => c2.finish(acc1.reply)).toThrow(LpError);
  });
});

describe('LineProxy: записи', () => {
  it('подмена байта в заголовке, в шифртексте и в теге и обрезка отвергаются', () => {
    const tamper = (change: (f: Uint8Array) => Uint8Array) => {
      const { client, server } = connect();
      return () => server.open(change(client.seal(REC.DATA, te.encode('важное'))));
    };
    const flip = (at: (f: Uint8Array) => number) => tamper(f => { const t = f.slice(); t[at(t)] ^= 1; return t; });
    expect(flip(() => 0)).toThrow(LpError); // тип
    expect(flip(() => 4)).toThrow(LpError); // номер записи
    expect(flip(() => 9)).toThrow(LpError); // начало шифртекста
    expect(flip(f => f.length - 1)).toThrow(LpError); // тег
    expect(tamper(f => f.slice(0, f.length - 3))).toThrow(LpError);
  });

  it('повтор и перестановка кадров отвергаются, порядок продолжается после ошибки только с верного кадра', () => {
    const { client, server } = connect();
    const f1 = client.seal(REC.DATA, te.encode('1'));
    const f2 = client.seal(REC.DATA, te.encode('2'));
    expect(() => server.open(f2)).toThrowError(/порядок/);
    expect(td.decode(server.open(f1).payload)).toBe('1');
    expect(() => server.open(f1)).toThrow(LpError); // повтор
    expect(td.decode(server.open(f2).payload)).toBe('2');
  });

  it('тип записи защищён: FIN нельзя выдать за DATA', () => {
    const { client, server } = connect();
    const f = client.seal(REC.FIN, te.encode('ok'));
    const t = f.slice(); t[0] = REC.DATA;
    expect(() => server.open(t)).toThrow(LpError);
  });

  it('длина кадра не выдаёт длину сообщения точно (случайное заполнение)', () => {
    const { client } = connect();
    const sizes = new Set(Array.from({ length: 40 }, () => client.seal(REC.DATA, te.encode('одно и то же')).length));
    expect(sizes.size).toBeGreaterThan(5);
  });

  it('большое сообщение проходит, слишком большое — нет', () => {
    const { client, server } = connect();
    const big = new Uint8Array(MAX_MESSAGE).fill(7);
    expect(server.open(client.seal(REC.DATA, big)).payload.length).toBe(MAX_MESSAGE);
    expect(() => client.seal(REC.DATA, new Uint8Array(MAX_MESSAGE + 5000))).toThrow(LpError);
  });
});

describe('LineProxy: сообщения и ссылка', () => {
  it('сообщение мультиплекса: вид, поток, метаданные и тело сохраняются', () => {
    const buf = encodeMsg({ kind: MSG.REQ, sid: 4_000_000_001, meta: { m: 'POST', p: '/api/login', h: { 'content-type': 'application/json' } }, body: te.encode('{"a":1}') });
    const m = decodeMsg(buf);
    expect(m.kind).toBe(MSG.REQ);
    expect(m.sid).toBe(4_000_000_001);
    expect(m.meta).toEqual({ m: 'POST', p: '/api/login', h: { 'content-type': 'application/json' } });
    expect(td.decode(m.body)).toBe('{"a":1}');
    expect(decodeMsg(encodeMsg({ kind: MSG.WS_CLOSE, sid: 1 })).meta).toBeNull();
  });

  it('повреждённое и чрезмерное сообщение — ошибка, а не падение', () => {
    expect(() => decodeMsg(new Uint8Array(3))).toThrow(LpError);
    const buf = encodeMsg({ kind: MSG.REQ, sid: 1, meta: { a: 1 } });
    const broken = concat(buf.slice(0, 5), Uint8Array.of(0, 0, 1, 0), buf.slice(9));
    expect(() => decodeMsg(broken)).toThrow(LpError);
    expect(() => encodeMsg({ kind: MSG.REQ, sid: 1, body: new Uint8Array(MAX_MESSAGE + 1) })).toThrow(LpError);
  });

  it('ссылка-приглашение: туда и обратно, ключ и порт проверяются', () => {
    const key = newPsk();
    const link = formatLink({ host: '203.0.113.7', port: 8443, tls: false, key, name: 'VPS демо' });
    expect(link.startsWith('lineproxy://203.0.113.7:8443?')).toBe(true);
    const back = parseLink(link);
    expect(back).toMatchObject({ host: '203.0.113.7', port: 8443, tls: false, name: 'VPS демо' });
    expect(pskToText(back.key)).toBe(pskToText(key));
    expect(parseLink(formatLink({ host: 'relay.example.org', port: 443, tls: true, key, name: '' })).tls).toBe(true);
    expect(() => parseLink('https://x.y/?k=1')).toThrow(LpError);
    expect(() => parseLink('lineproxy://host?k=' + pskToText(key))).toThrow(LpError); // без порта
    expect(() => parseLink('lineproxy://1.2.3.4:80')).toThrow(LpError); // без ключа
    expect(() => pskFromText('короткий')).toThrow(LpError);
  });

  it('ссылка с путём: узел за nginx домена (wss://charg3d.ru/lineops/lp)', async () => {
    const key = newPsk();
    const link = formatLink({ host: 'charg3d.ru', port: 443, tls: true, key, name: '', path: '/lineops/lp' });
    expect(link.startsWith('lineproxy://charg3d.ru:443/lineops/lp?')).toBe(true);
    const back = parseLink(link);
    expect(back).toMatchObject({ host: 'charg3d.ru', port: 443, tls: true, path: '/lineops/lp' });
    const { relayUrl } = await import('../client');
    expect(relayUrl(back)).toBe('wss://charg3d.ru:443/lineops/lp');
    // Без пути — как раньше, /lp
    expect(relayUrl(parseLink(formatLink({ host: '203.0.113.7', port: 8443, tls: false, key, name: '' })))).toBe('ws://203.0.113.7:8443/lp');
    expect(() => parseLink(`lineproxy://x.y:443/lp%00x?k=${pskToText(key)}`)).toThrow(LpError);
  });
});
