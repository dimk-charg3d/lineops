import http from 'node:http';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { parseCall, melAdvice, explainDispatch, shiftSummary, copilotQuery } from './ai.mjs';
import { createApp } from './app.mjs';
import { openStore } from './store.mjs';
import { ShiftEngine } from '../src/engine/ShiftEngine';

describe('LineOps Copilot AI', () => {
  it('парсинг вызова извлекает борт, стоянку, рейс и дефект', async () => {
    const res = await parseCall('Срочный вызов борт RA-73012 на стоянке 104, рейс SU-1420, течь гидросистемы контура G');
    expect(res.parsed.aircraft).toBe('RA-73012');
    expect(res.parsed.stand).toBe('104');
    expect(res.parsed.flight).toBe('SU-1420');
    expect(res.parsed.ataChapter).toBe('29');
    expect(res.parsed.priority).toBe('AOG');
    expect(res.parsed.recommendedSpecialization).toBe('B1');
  });

  it('парсинг шасси и колеса определяет категорию URGENT и ATA 32', async () => {
    const res = await parseCall('Стоянка 214 перегрев тормозов левой стойки шасси');
    expect(res.parsed.stand).toBe('214');
    expect(res.parsed.ataChapter).toBe('32');
    expect(res.parsed.priority).toBe('URGENT');
  });

  it('рекомендация MEL возвращает категорию отсрочки и эксплуатационные ограничения', async () => {
    const hyd = await melAdvice({ ataChapter: '29' });
    expect(hyd.canDefer).toBe(true);
    expect(hyd.melCategory).toBe('B');
    expect(hyd.placardRequired).toBe(true);
    expect(hyd.opsLimits).toContain('CAT III');

    const noGo = await melAdvice({ ataChapter: '27' });
    expect(noGo.canDefer).toBe(false);
    expect(noGo.melCategory).toBeNull();
  });

  it('Explainable AI рассчитывает запас SLA и обоснование назначения', async () => {
    const exp = await explainDispatch({ taskId: 'call-104', stand: '104', priority: 'AOG', etaMin: 6.2 });
    expect(exp.metrics.etaMin).toBe(6.2);
    expect(exp.metrics.slaMarginMin).toBe(8.8);
    expect(exp.metrics.riskLevel).toBe('LOW');
    expect(exp.explanation).toContain('венгерским алгоритмом');
  });

  it('сводка смены формирует метрики готовности и рекомендации', async () => {
    const sum = await shiftSummary({ roomCode: 'K7Q2' });
    expect(sum.room).toBe('K7Q2');
    expect(sum.kpi.slaCompliancePercent).toBe(100);
    expect(sum.recommendations.length).toBeGreaterThan(0);
  });

  it('Copilot отвечает на вопросы диспетчера по обстановке', async () => {
    const aog = await copilotQuery({ prompt: 'какие борта в AOG?' });
    expect(aog.intent).toBe('AOG_STATUS');

    const workers = await copilotQuery({ prompt: 'хватит ли инженеров B1?' });
    expect(workers.intent).toBe('WORKER_AVAILABILITY');
  });

  describe('Реальная интеграция с LLM (OpenAI / Ollama протокол)', () => {
    let mockLlmServer;
    let mockPort;
    const oldApiUrl = process.env.AI_API_URL;

    beforeAll(async () => {
      mockLlmServer = http.createServer((req, res) => {
        let body = '';
        req.on('data', c => { body += c; });
        req.on('end', () => {
          const parsed = JSON.parse(body || '{}');
          const isJsonMode = parsed.response_format?.type === 'json_object';
          const replyContent = isJsonMode
            ? JSON.stringify({
                aircraft: 'RA-96001',
                stand: '120',
                flight: 'SU-200',
                defectName: 'Отказ датчика высоты',
                ataChapter: '34',
                priority: 'URGENT',
                recommendedSpecialization: 'B2'
              })
            : 'Ответ LLM: на перроне 3 свободных инженера B1, дефекты закрываются штатно.';

          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: replyContent } }]
          }));
        });
      });

      await new Promise(resolve => {
        mockLlmServer.listen(0, '127.0.0.1', () => {
          mockPort = mockLlmServer.address().port;
          resolve();
        });
      });

      process.env.AI_API_URL = `http://127.0.0.1:${mockPort}/v1`;
    });

    afterAll(async () => {
      if (oldApiUrl !== undefined) process.env.AI_API_URL = oldApiUrl;
      else delete process.env.AI_API_URL;
      await new Promise(r => mockLlmServer.close(r));
    });

    it('парсинг вызова обращается к LLM и извлекает результат модели', async () => {
      const res = await parseCall('Срочно борт RA-96001 на 120 стоянка');
      expect(res.provider).toBe('llm');
      expect(res.parsed.aircraft).toBe('RA-96001');
      expect(res.parsed.stand).toBe('120');
      expect(res.parsed.ataChapter).toBe('34');
      expect(res.parsed.recommendedSpecialization).toBe('B2');
    });

    it('Copilot обращается к LLM и возвращает сгенерированный ответ', async () => {
      const res = await copilotQuery({ prompt: 'какая обстановка на перроне?' });
      expect(res.provider).toBe('llm');
      expect(res.reply).toContain('Ответ LLM');
    });
  });

  describe('HTTP эндпоинты', () => {
    let app, base, deskToken;
    const secret = 'ai-test-secret';

    beforeAll(async () => {
      delete process.env.AI_API_URL;
      app = createApp({
        store: openStore(),
        engineerPin: '4321',
        secret,
        openStand: true,
        docs: true,
        createEngine: () => new ShiftEngine(),
        restoreEngine: s => ShiftEngine.restore(s)
      });
      base = `http://127.0.0.1:${await app.listen(0, '127.0.0.1', { runClock: false })}`;
      const roomRes = await fetch(`${base}/api/rooms`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({})
      });
      const roomData = await roomRes.json();
      deskToken = roomData.token;
    });

    afterAll(async () => {
      await app?.close();
    });

    it('POST /api/ai/parse-call без авторизации', async () => {
      const res = await fetch(`${base}/api/ai/parse-call`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: 'Борт RA-89014 стоянка 115 течь масла двигателя AOG' })
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.parsed.aircraft).toBe('RA-89014');
      expect(data.parsed.priority).toBe('AOG');
    });

    it('POST /api/ai/mel-advice без авторизации', async () => {
      const res = await fetch(`${base}/api/ai/mel-advice`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ ataChapter: '21' })
      });
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.melCategory).toBe('C');
      expect(data.canDefer).toBe(true);
    });

    it('POST /api/ai/explain-dispatch требует токен', async () => {
      const unauth = await fetch(`${base}/api/ai/explain-dispatch`, { method: 'POST' });
      expect(unauth.status).toBe(401);

      const authed = await fetch(`${base}/api/ai/explain-dispatch`, {
        method: 'POST',
        headers: { 'authorization': `Bearer ${deskToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ stand: '104', etaMin: 5.5 })
      });
      expect(authed.status).toBe(200);
      const data = await authed.json();
      expect(data.metrics.slaMarginMin).toBe(9.5);
    });

    it('POST /api/ai/shift-summary и POST /api/ai/copilot с токеном', async () => {
      const summary = await fetch(`${base}/api/ai/shift-summary`, {
        method: 'POST',
        headers: { 'authorization': `Bearer ${deskToken}` }
      });
      expect(summary.status).toBe(200);

      const copilot = await fetch(`${base}/api/ai/copilot`, {
        method: 'POST',
        headers: { 'authorization': `Bearer ${deskToken}`, 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'есть ли риски по sla?' })
      });
      expect(copilot.status).toBe(200);
      const copilotData = await copilot.json();
      expect(copilotData.intent).toBe('SLA_RISK');
    });
  });
});
