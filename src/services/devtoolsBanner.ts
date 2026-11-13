/**
 * DevTools Console Banner & Turbo Easter Egg for LineOps
 * Architect: charg3d
 */

declare global {
  interface Window {
    lineops?: {
      turbo: (enable?: boolean) => void;
      help: () => void;
    };
    __lineops_turbo?: boolean;
  }
}

let initialized = false;

export function initDevtoolsBanner(): void {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;

  window.lineops = {
    turbo: (enable = true) => {
      window.__lineops_turbo = enable;
      if (enable) {
        window.dispatchEvent(new CustomEvent('lineops:speed', { detail: 50 }));
        console.log(
          '%c🚀 [LINEOPS TURBO ACTIVATED]: Форсаж включён! Скорость инженеров увеличена в 5 раз.',
          'color:#00F0FF;font-weight:bold;font-size:13px;text-shadow:0 0 6px #00F0FF;'
        );
      } else {
        window.dispatchEvent(new CustomEvent('lineops:speed', { detail: 1 }));
        console.log('%c[LINEOPS TURBO]: Форсаж отключён.', 'color:#8B9CFF;font-weight:bold;');
      }
    },
    help: () => {
      console.log(
        '%cДоступные команды:\n  window.lineops.turbo() - форсаж инженеров на перроне (5x + след форсажа)\n  window.lineops.turbo(false) - сброс скорости',
        'color:#ECECF2;font-family:monospace;'
      );
    }
  };

  const BANNER = `
%c  _     _               ___              
 | |   (_)_ __   ___   / _ \\ _ __  ___   
 | |   | | '_ \\ / _ \\ | | | | '_ \\/ __|  
 | |___| | | | |  __/ | |_| | |_) \\__ \\  
 |_____|_|_| |_|\\___|  \\___/| .__/|___/  
                            |_|          
%cLINEOPS DISPATCH CORE · UUEE / SVO
Architect: charg3d (Лицейское Братство)
Algorithm: Hungarian O(V³) · Protocol: Custom Binary Socket · Mode: B2B SaaS
------------------------------------------------------------------------
🚀 Включить форсаж инженеров: window.lineops.turbo()
`;

  console.log(
    BANNER,
    'color: #8B9CFF; font-weight: bold; font-family: monospace;',
    'color: #34D399; font-family: monospace; font-weight: 500;'
  );
}
