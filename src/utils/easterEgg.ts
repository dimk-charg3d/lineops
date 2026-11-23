import { nativePlayEasterEgg } from '../services/nativeShell';

export function playEasterEggSound(): void {
  if (nativePlayEasterEgg()) return;
  try {
    const baseUrl = (typeof import.meta !== 'undefined' && import.meta.env?.BASE_URL) || './';
    const cleanBase = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    const audio = new Audio(`${cleanBase}sounds/aleksey.mp3`);
    audio.volume = 1.0;
    audio.play().catch(() => {
      try {
        const a2 = new Audio('./sounds/aleksey.mp3');
        a2.volume = 1.0;
        a2.play().catch(() => {});
      } catch {}
    });
  } catch {}
}
