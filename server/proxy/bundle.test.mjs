import { describe, it, expect } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { build } from 'vite';
import { WebSocketServer } from 'ws';
import { LineProxyClient, tunnelFetch } from '../../src/lineproxy/client';
import { parseLink } from '../../src/lineproxy/protocol';

/**
 * Узел, собранный в один файл (то, что кладётся на VPS), а не исходники: ошибки бандлинга
 * (например, заглушки нативных модулей ws) видны только здесь. Тест собирает бандл, запускает
 * его отдельным процессом и ходит в него настоящим клиентом туннеля.
 */
describe('узел, собранный в один файл', () => {
  it('поднимается, принимает туннель, пробрасывает запрос и сокет', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lineproxy-bundle-'));
    const upServer = http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ ok: true, url: req.url })); });
    const wss = new WebSocketServer({ noServer: true });
    upServer.on('upgrade', (req, s, h) => wss.handleUpgrade(req, s, h, ws => ws.on('message', d => ws.send(`эхо:${d}`))));
    await new Promise(r => upServer.listen(0, '127.0.0.1', r));
    const upPort = upServer.address().port;
    let child;
    try {
      await build({ configFile: path.resolve('vite.proxy.config.ts'), logLevel: 'silent', build: { outDir: path.join(dir, 'dist'), emptyOutDir: true } });
      const bundle = path.join(dir, 'dist', 'lineproxy.mjs');
      const cfg = path.join(dir, 'lineproxy.json');
      const port = 20000 + Math.floor(Math.random() * 20000);
      execFileSync(process.execPath, [bundle, 'init', '--config', cfg, '--host', '127.0.0.1', '--port', String(port), '--upstream', `http://127.0.0.1:${upPort}/`, '--quiet']);
      const link = execFileSync(process.execPath, [bundle, 'link', '--config', cfg, '--raw']).toString().trim();
      child = spawn(process.execPath, [bundle, 'run', '--config', cfg], { stdio: 'ignore' });
      for (let i = 0; i < 40; i++) {
        try { if ((await fetch(`http://127.0.0.1:${port}/lp/health`)).ok) break; } catch { /* ещё поднимается */ }
        await new Promise(r => setTimeout(r, 150));
      }
      const client = new LineProxyClient(parseLink(link));
      const res = await tunnelFetch(client, '/api/echo?q=1');
      expect(await res.json()).toEqual({ ok: true, url: '/api/echo?q=1' });
      const sock = client.openSocket('/ws');
      const got = [];
      sock.onmessage = ev => got.push(ev.data);
      await new Promise((resolve, reject) => { sock.onopen = resolve; sock.onclose = () => reject(new Error('сокет закрылся')); });
      sock.send('привет');
      await new Promise(r => setTimeout(r, 300));
      expect(got).toContain('эхо:привет');
      expect(child.exitCode).toBeNull(); // узел не упал на кадрах клиента
      client.close();
    } finally {
      child?.kill();
      upServer.close(); for (const c of wss.clients) c.terminate();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60000);
});
