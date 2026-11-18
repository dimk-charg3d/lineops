import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Header } from '../../components/Header';
import { useSimulationEngine } from '../useSimulationEngine';
import type { RemoteShift } from '../useSimulationEngine';
import { ShiftEngine } from '../../engine/ShiftEngine';
import type { EngineState } from '../../engine/ShiftEngine';

describe('Speed switching responsiveness', () => {
  it('Header рендерит текущую скорость и подсказку переключения', () => {
    let changedSpeed = 0;
    const html = renderToStaticMarkup(
      <Header
        tasks={[]}
        dispatchStats={[]}
        simSpeed={1}
        onSimSpeedChange={(s) => { changedSpeed = s; }}
        isPaused={false}
        onTogglePause={() => {}}
        simClockSec={3600}
        showAircraft={true}
        onToggleAircraft={() => {}}
        showHeat={false}
        onToggleHeat={() => {}}
        airfieldMode="SVO"
        onSetAirfieldMode={() => {}}
        onOpenLocationBuilder={() => {}}
        onOpenSvoOsm={() => {}}
        onRunScenario={() => {}}
        dayPart="DAY"
        shiftStartHour={8}
        onOpenAnalytics={() => {}}
        onOpenShiftConfig={() => {}}
        onOpenRegulation={() => {}}
        onOpenIntegration={() => {}}
        workerCount={10}
        isPhoneOpen={false}
        onTogglePhone={() => {}}
        pendingNotifications={0}
        role="DISPATCHER"
        onRoleChange={() => {}}
      />
    );

    expect(html).toContain('×1');
    expect(html).toContain('Скорость симуляции ×1');
    expect(html).toContain('Нажмите — ×5');
  });

  it('useSimulationEngine с remote обновляет simClockRef и скорость мгновенно', () => {
    const engine = new ShiftEngine();
    const initialState: EngineState = {
      ...engine.getState(),
      simSpeed: 1,
      simClockSec: 100,
      isPaused: false
    };

    let sentCmd: any = null;
    const remote: RemoteShift = {
      state: initialState,
      revision: 1,
      send: (cmd) => { sentCmd = cmd; },
      toast: null
    };

    let hookResult: ReturnType<typeof useSimulationEngine>;
    function TestComponent() {
      hookResult = useSimulationEngine([], [], 'SVO', remote);
      return null;
    }

    const el = React.createElement(TestComponent);
    renderToStaticMarkup(el);

    expect(hookResult!.simSpeed).toBe(1);
    expect(hookResult!.simClockRef.current?.rate).toBe(1);

    // Call setSimSpeed(20)
    hookResult!.setSimSpeed(20);

    // Verify command was sent
    expect(sentCmd).toEqual({ type: 'SET_SPEED', speed: 20 });
    // Verify simClockRef is updated immediately with rate 20
    expect(hookResult!.simClockRef.current?.rate).toBe(20);
  });
});
