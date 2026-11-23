/**
 * Точка входа ядра для сервера: собирается в server/build/engine.mjs
 * (npm run build:engine) и не тянет React и DOM.
 */
export { ShiftEngine, NO_REPLY_TIMEOUT_SEC, AOG_REPLY_TIMEOUT_SEC, SCENARIO_NAMES } from './ShiftEngine';
// Ключ аэропорта: у каждого аэропорта своя смена со своим кодом (/api/rooms/airport)
export { airportKeyOf } from './airports';
export type { EngineCommand, EngineCommandType, EngineEvent, EngineState, EngineSnapshot } from './ShiftEngine';
export type { CrewOptions, CrewOption } from './types';
export { parseMetarWeather, WEATHER_PROFILES, WEATHER_ORDER } from '../core/weather';

// Для бота: сцена перрона, картинка маршрута и вызов из стоянки и неисправности
export { buildSvoScene, buildCustomScene, buildVdnkhScene } from '../services/mapScene';
export { renderRouteSvg } from '../services/routeImage';
export { buildCallTask, isAogDefect } from '../services/callFactory';
export { DEFECT_TYPES } from '../constants';
export { FAULT_SYSTEMS, FAULT_CATALOG, VEHICLE_KIND_LABELS, getFaultById, getFaultsBySystem } from '../constants/faultCatalog';
export { formatSimClock } from '../utils/time';
export { svoRoadSectionAt, isMtkRunning, mtkTunnelKeys } from '../services/dijkstra';
export { VDNKH_ELEMENTS, VDNKH_CONNECTIONS, VDNKH_DECOR, VDNKH_GEO, VDNKH_SERVICE_ZONES, VDNKH_STANDS, VDNKH_FACILITIES } from '../constants/vdnkh';
export { snapToVdnkhRoads } from '../services/gpsTracker';

