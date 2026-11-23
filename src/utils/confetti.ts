/**
 * Полноэкранный салют конфетти на чистом Canvas без внешних зависимостей.
 */
export function launchFullscreenConfetti(): void {
  if (typeof document === 'undefined') return;

  const canvas = document.createElement('canvas');
  canvas.style.position = 'fixed';
  canvas.style.inset = '0';
  canvas.style.width = '100vw';
  canvas.style.height = '100vh';
  canvas.style.zIndex = '99999';
  canvas.style.pointerEvents = 'none';
  document.body.appendChild(canvas);

  const ctx = canvas.getContext('2d');
  if (!ctx) {
    canvas.remove();
    return;
  }

  const dpr = window.devicePixelRatio || 1;
  const width = window.innerWidth;
  const height = window.innerHeight;
  canvas.width = Math.floor(width * dpr);
  canvas.height = Math.floor(height * dpr);
  ctx.scale(dpr, dpr);

  const colors = ['#38bdf8', '#0ea5e9', '#60a5fa', '#3b82f6', '#93c5fd', '#34d399', '#fbbf24', '#f472b6'];
  const count = 130;
  const particles = Array.from({ length: count }, () => {
    const angle = Math.random() * Math.PI * 2;
    const speed = Math.random() * 14 + 6;
    return {
      x: width / 2,
      y: height * 0.45,
      vx: Math.cos(angle) * speed * (0.8 + Math.random() * 0.5),
      vy: Math.sin(angle) * speed - 6,
      size: Math.random() * 6 + 4,
      color: colors[Math.floor(Math.random() * colors.length)],
      rotation: Math.random() * Math.PI * 2,
      vRotation: (Math.random() - 0.5) * 0.25,
      alpha: 1,
      wobble: Math.random() * 10,
      wobbleSpeed: Math.random() * 0.12 + 0.05
    };
  });

  const startTime = performance.now();
  const duration = 2800;

  function render(now: number) {
    const elapsed = now - startTime;
    const progress = Math.min(1, elapsed / duration);

    if (!ctx) return;
    ctx.clearRect(0, 0, width, height);

    let alive = false;
    for (const p of particles) {
      p.x += p.vx;
      p.y += p.vy;
      p.vy += 0.38; // гравитация
      p.vx *= 0.982;
      p.rotation += p.vRotation;
      p.wobble += p.wobbleSpeed;

      if (progress > 0.45) {
        p.alpha = Math.max(0, 1 - (progress - 0.45) / 0.55);
      }

      if (p.alpha > 0.02 && p.y < height + 40) {
        alive = true;
        ctx.save();
        ctx.globalAlpha = p.alpha;
        ctx.translate(p.x, p.y);
        ctx.rotate(p.rotation);
        ctx.fillStyle = p.color;
        const scaleX = Math.cos(p.wobble);
        ctx.fillRect(-p.size / 2 * scaleX, -p.size / 2, p.size * Math.abs(scaleX), p.size);
        ctx.restore();
      }
    }

    if (alive && progress < 1) {
      requestAnimationFrame(render);
    } else {
      canvas.remove();
    }
  }

  requestAnimationFrame(render);
}
