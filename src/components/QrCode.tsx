/**
 * QR-код ссылки (SVG): сканируется телефоном с экрана диспетчерской.
 * Всегда чёрный на белом — камеры хуже читают инвертированный код.
 */
import React, { useMemo } from 'react';
import qrcode from 'qrcode-generator';

export const QrCode: React.FC<{ value: string; size?: number; title?: string }> = ({ value, size = 148, title }) => {
  const path = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(value);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { d, n };
  }, [value]);
  const pad = 2;
  return (
    <svg
      width={size}
      height={size}
      viewBox={`${-pad} ${-pad} ${path.n + pad * 2} ${path.n + pad * 2}`}
      shapeRendering="crispEdges"
      role="img"
      aria-label={title || value}
      className="rounded-lg shrink-0"
      style={{ background: '#fff' }}
    >
      <path d={path.d} fill="#0b1220" />
    </svg>
  );
};

export default QrCode;
