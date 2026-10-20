// QR на сайт для слайдов: node make_qr.mjs → assets/qr.json (матрица), затем make_qr.py рисует PNG
import { createRequire } from 'module';
import fs from 'fs';
const require = createRequire(import.meta.url);
const qr = require(process.env.QRLIB || 'qrcode-generator')(0, 'M');
qr.addData('https://charg3d.ru/lineops/'); qr.make();
const n = qr.getModuleCount();
fs.writeFileSync('assets/qr.json', JSON.stringify(Array.from({ length: n }, (_, y) => Array.from({ length: n }, (_, x) => qr.isDark(y, x) ? 1 : 0))));
console.log(n);
