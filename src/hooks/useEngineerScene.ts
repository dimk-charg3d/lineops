/**
 * Карта под маршрутом навигатора инженера. Шереметьево строится на месте — оно
 * одно и то же у всех смен; свой полигон смены сервер присылает один раз по
 * запросу и снова, когда диспетчер его меняет (ключ airfield.key). Без сервера
 * (соседняя вкладка) у своего полигона карты нет — навигатор рисует сетку.
 */
import { useEffect, useMemo, useState } from 'react';
import { buildCustomScene, buildSvoScene, type MapScene } from '../services/mapScene';
import { fetchScene, type Session } from '../services/serverLink';
import type { BridgeSnapshot } from '../services/engineerBridge';
import { VDNKH_ELEMENTS, VDNKH_CONNECTIONS, VDNKH_DECOR } from '../constants/vdnkh';

let svoScene: MapScene | null = null;
const svo = () => (svoScene ??= buildSvoScene());

const vdnkh = () => buildCustomScene(VDNKH_ELEMENTS, VDNKH_CONNECTIONS, VDNKH_DECOR);

export function useEngineerScene(airfield: BridgeSnapshot['airfield'], session: Session | null): MapScene | null {
  const [custom, setCustom] = useState<{ key: string; scene: MapScene } | null>(null);
  const mode = airfield?.mode;
  const key = airfield?.key;

  useEffect(() => {
    if (!mode || mode === 'SVO' || !key || !session || custom?.key === key) return;
    let alive = true;
    void fetchScene(session).then(r => {
      if (!alive || !r || (r.mode !== 'CUSTOM' && r.mode !== 'VDNKH')) return;
      try {
        const decor = r.mode === 'VDNKH' ? VDNKH_DECOR : (r as any).decor;
        setCustom({ key, scene: buildCustomScene(r.elements, r.connections, decor) });
      } catch { /* карта не собралась — останется пресет */ }
    });
    return () => { alive = false; };
  }, [mode, key, session, custom?.key]);

  return useMemo(() => {
    if (mode === 'VDNKH') return custom && custom.key === key ? custom.scene : vdnkh();
    if (mode === 'SVO') return svo();
    if (mode === 'CUSTOM' && custom && custom.key === key) return custom.scene;
    return vdnkh();
  }, [mode, key, custom]);
}
