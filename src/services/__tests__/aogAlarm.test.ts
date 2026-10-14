import { describe, it, expect } from 'vitest';
import { isAogAlarm, aogSecondsLeft } from '../../components/AogAlarm';
import { remainingRoute } from '../../components/EngineerFeed';
import { AOG_REPLY_TIMEOUT_SEC, replyTimeoutSec, NO_REPLY_TIMEOUT_SEC } from '../../core/replyTimeouts';

describe('тревога AOG на экране инженера', () => {
  it('включается только для AOG, ждущего ответа', () => {
    expect(isAogAlarm({ status: 'SENT', priority: 'AOG' })).toBe(true);
    expect(isAogAlarm({ status: 'ACCEPTED', priority: 'AOG' })).toBe(false);
    expect(isAogAlarm({ status: 'SENT', priority: 'URGENT' })).toBe(false);
    expect(isAogAlarm(undefined)).toBe(false);
  });

  it('обратный отсчёт до передачи вызова другому', () => {
    expect(aogSecondsLeft({ sentAtSimSec: 100 }, 100)).toBe(AOG_REPLY_TIMEOUT_SEC);
    expect(aogSecondsLeft({ sentAtSimSec: 100 }, 112.4)).toBe(AOG_REPLY_TIMEOUT_SEC - 12);
    expect(aogSecondsLeft({ sentAtSimSec: 100 }, 500)).toBe(0);
  });

  it('AOG ждёт ответа короче обычного вызова', () => {
    expect(replyTimeoutSec('AOG')).toBe(AOG_REPLY_TIMEOUT_SEC);
    expect(replyTimeoutSec('ROUTINE')).toBe(NO_REPLY_TIMEOUT_SEC);
    expect(AOG_REPLY_TIMEOUT_SEC).toBeLessThan(NO_REPLY_TIMEOUT_SEC);
  });
});

describe('актуальный маршрут инженера', () => {
  const path = [{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }];

  it('остаток пути начинается с текущей точки', () => {
    expect(remainingRoute({ x: 5, y: 0, pathWaypoints: path, currentSegmentIndex: 0 }))
      .toEqual([{ x: 5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 20, y: 10 }]);
    expect(remainingRoute({ x: 15, y: 10, pathWaypoints: path, currentSegmentIndex: 2 }))
      .toEqual([{ x: 15, y: 10 }, { x: 20, y: 10 }]);
  });

  it('без пути или в его конце — нет актуального маршрута', () => {
    expect(remainingRoute({ x: 0, y: 0, pathWaypoints: undefined, currentSegmentIndex: undefined })).toBeNull();
    expect(remainingRoute({ x: 20, y: 10, pathWaypoints: path, currentSegmentIndex: 3 })).toBeNull();
  });
});
