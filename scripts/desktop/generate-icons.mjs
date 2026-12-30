// Генерация иконок LineOps для Desktop (Linux и Windows).
//
// Источники:
//   public/icon-512.png — растровый мастер 512x512
//   public/favicon.svg  — векторный мастер
//
// Результат в build/:
//   build/icon.png             — Linux / Electron AppImage icon (512x512)
//   build/icons/${size}x${size}.png — Linux hicolor icons (16, 24, 32, 48, 64, 128, 256, 512)
//   build/icon.ico             — Windows multi-resolution icon (16, 24, 32, 48, 64, 128, 256)
//
// Автор: Фастовец Дмитрий.
import { execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const BUILD = path.join(ROOT, 'build');
const ICONS_DIR = path.join(BUILD, 'icons');
const MASTER_PNG = path.join(ROOT, 'public/icon-512.png');
const MASTER_SVG = path.join(ROOT, 'public/favicon.svg');

const SIZES = [16, 24, 32, 48, 64, 128, 256, 512];
const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

export function generateIcons() {
  fs.mkdirSync(ICONS_DIR, { recursive: true });

  const iconPng = path.join(BUILD, 'icon.png');
  const iconIco = path.join(BUILD, 'icon.ico');

  // Проверяем наличие Python PIL или ImageMagick
  let generated = false;

  // 1. Попытка через Python PIL (быстро, без внешних C-утилит)
  try {
    const pyScript = `
from PIL import Image
import os, sys

src = sys.argv[1]
build_dir = sys.argv[2]
icons_dir = os.path.join(build_dir, "icons")

img = Image.open(src).convert("RGBA")
img.save(os.path.join(build_dir, "icon.png"), format="PNG")

sizes = [16, 24, 32, 48, 64, 128, 256, 512]
for s in sizes:
    resized = img.resize((s, s), Image.Resampling.LANCZOS)
    resized.save(os.path.join(icons_dir, f"{s}x{s}.png"), format="PNG")

ico_sizes = [(s, s) for s in [16, 24, 32, 48, 64, 128, 256]]
img.save(os.path.join(build_dir, "icon.ico"), format="ICO", sizes=ico_sizes)
print("OK")
`;
    execFileSync('python3', ['-c', pyScript, MASTER_PNG, BUILD], { stdio: 'pipe' });
    generated = true;
  } catch (err) {
    // fallback к ImageMagick
  }

  // 2. Если Python недоступен — используем ImageMagick
  if (!generated) {
    try {
      const magickCmd = execSync('which magick 2>/dev/null || which convert 2>/dev/null').toString().trim();
      if (!magickCmd) throw new Error('Neither Python PIL nor ImageMagick found');

      // Копируем мастер в build/icon.png
      fs.copyFileSync(MASTER_PNG, iconPng);

      // Генерируем размеры
      for (const s of SIZES) {
        execFileSync(magickCmd, [MASTER_PNG, '-resize', `${s}x${s}`, path.join(ICONS_DIR, `${s}x${s}.png`)]);
      }

      // Генерируем .ico с несколькими слоями
      execFileSync(magickCmd, [MASTER_PNG, '-define', `icon:auto-resize=${ICO_SIZES.join(',')}`, iconIco]);
      generated = true;
    } catch (err) {
      console.warn('Предупреждение при генерации иконок:', err.message);
      // Минимальный фоллбэк: хотя бы скопировать PNG
      if (!fs.existsSync(iconPng)) fs.copyFileSync(MASTER_PNG, iconPng);
      for (const s of SIZES) {
        const target = path.join(ICONS_DIR, `${s}x${s}.png`);
        if (!fs.existsSync(target)) fs.copyFileSync(MASTER_PNG, target);
      }
    }
  }

  return {
    iconPng,
    iconIco,
    iconsDir: ICONS_DIR,
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const res = generateIcons();
  console.log(`Иконки созданы: ${res.iconPng}, ${res.iconIco}, ${res.iconsDir}`);
}
