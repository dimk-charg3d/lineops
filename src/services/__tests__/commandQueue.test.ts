import { describe, expect, it } from 'vitest';
import { CommandQueue, RESEND_MS, withPendingAnswers } from '../commandQueue';

const memory = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } }; };

describe('очередь действий инженера', () => {
  it('переживает перезапуск приложения', () => {
    const s = memory();
    new CommandQueue('k', s).enqueue({ type: 'RESPOND', notificationId: 'N', accept: true });
    expect(new CommandQueue('k', s).pending).toHaveLength(1);
  });

  it('без связи ничего не теряется; с появлением связи уходит по одному и по порядку', () => {
    const q = new CommandQueue('k', memory());
    q.enqueue({ type: 'RESPOND', notificationId: 'N', accept: true });
    q.enqueue({ type: 'SET_PRIORITY', taskId: 'T', priority: 'AOG' });
    q.flush(() => false);
    expect(q.pending).toHaveLength(2);
    const sent: any[] = [];
    const send = (m: any) => { sent.push(m); return true; };
    q.flush(send);
    q.flush(send);
    expect(sent.map(m => m.cmd.type)).toEqual(['RESPOND']);
    q.ack(sent[0].cid);
    q.flush(send);
    expect(sent.map(m => m.cmd.type)).toEqual(['RESPOND', 'SET_PRIORITY']);
  });

  it('нет подтверждения — повтор с тем же номером', () => {
    let t = 1000;
    const q = new CommandQueue('k', memory(), () => t);
    q.enqueue({ type: 'WITHDRAW', notificationId: 'N', reason: 'x' });
    const sent: any[] = [];
    const send = (m: any) => { sent.push(m); return true; };
    q.flush(send);
    t += RESEND_MS + 1;
    q.flush(send);
    expect(sent).toHaveLength(2);
    expect(sent[1].cid).toBe(sent[0].cid);
  });

  it('передумал без связи: на вызов уходит последний ответ', () => {
    const q = new CommandQueue('k', memory());
    q.enqueue({ type: 'RESPOND', notificationId: 'N', accept: true });
    q.enqueue({ type: 'RESPOND', notificationId: 'N', accept: false });
    expect(q.pending.map(p => p.cmd.accept)).toEqual([false]);
  });

  it('экран показывает ответ из очереди как данный, чужие вызовы не трогает', () => {
    const q = new CommandQueue('k', memory());
    q.enqueue({ type: 'RESPOND', notificationId: 'A', accept: true });
    const out = withPendingAnswers([{ id: 'A', status: 'SENT' }, { id: 'B', status: 'SENT' }], q.pending);
    expect(out.map(n => n.status)).toEqual(['ACCEPTED', 'SENT']);
  });
});
