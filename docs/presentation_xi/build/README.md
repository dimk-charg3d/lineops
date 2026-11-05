# Сборка колод LineOps · XI

Здесь генераторы колод. Готовые PDF лежат уровнем выше, в `docs/presentation_xi/`.

| Колода | Генератор | PDF |
|---|---|---|
| v2 — 15 слайдов (дизайнерская, сдаётся жюри); приложение A1–A5 только в `out/` | `build.py` → `out/index.html`, режим «Презентация» в приложении: `src/pitch/slides.generated.ts`, `public/pitch/` | первые 15 снимков → `../LineOps_XI_15_v2.pdf`, копия — `docs/contest/Презентация_LineOps.pdf` |
| **Защита — 4 слайда (основная для выступления)** | `make_clouds.py` (фоны), затем `build_xi_short.py` → `out_xi/index.html`; цифры считает `build_short.py` | `../LineOps_XI_4.pdf` |
| XI — 15 слайдов, старая версия | `build_xi15.py` → `index.html` | `../LineOps_XI_15.pdf` |

## Пересборка
```bash
cd docs/presentation_xi/build
# v2
python3 make_art.py 2>/dev/null; for f in make_art[2-9].py; do python3 $f; done   # арты из photos/ и icons/ → assets/
python3 build.py                                                                  # → out/index.html
PLAYWRIGHT_MJS=/путь/к/playwright/index.mjs node xi_skill/shoot.mjs out ../LineOps_XI_15_v2.pdf
cp ../LineOps_XI_15_v2.pdf ../../Презентация_LineOps.pdf
# XI
python3 build_xi15.py                                                             # → index.html
PLAYWRIGHT=/путь/к/playwright node shoot.mjs && python3 make_pdf.py               # → ../LineOps_XI_15.pdf
```
`xi_skill/` — копия библиотеки стиля XI (`xi.py`, `art.py`, шрифты, `shoot.mjs`), чтобы папка была самодостаточной.
Playwright по умолчанию берётся из `~/Projects/SmartKIM/node_modules`.

## Откуда числа
Все цифры считаются при сборке из проекта: `docs/contest/Результаты_контрольных_тестов.md` (`npm run report`), `tests.txt` (`npx vitest run`),
`tests_history.json` (прогон vitest на 6 версиях), `ci_runs.json` (`gh api …/actions/runs`), `git` (origin/main).
Экономика — формула из `docs/economics/ECONOMICS_AND_BENCHMARKS.md`, допущения помечены на слайдах.

## Изображения и лицензии
| Файл | Источник | Лицензия |
|---|---|---|
| photos/ssj_front.jpg | Sukhoi SuperJet 100, SuperJet International, Wikimedia Commons | CC BY-SA 2.0 |
| photos/engine_engineer.jpg | J-C G, Wikimedia Commons (надпись на спине закрашена) | CC BY-SA 3.0 |
| photos/pd14.jpg | Vitaly V. Kuzmin, PD-14 at MAKS-2015 | CC BY-SA 4.0 |
| photos/pusher.jpg | Brussels Airport, Flickr / Commons | CC BY-SA 2.0 |
| photos/knight.jpg | MichaelMaggs, Chess piece – White knight | CC BY-SA 2.5 |
| photos/hourglass.jpg | S Sepp, Wooden hourglass 3 | CC BY-SA 3.0 |
| photos/gsh6.jpg | Stahlkocher, Gsh-6 pilot helmet noBG | CC BY-SA 3.0 |
| photos/einstein.jpg | O. J. Turner, 1947 | общественное достояние |
| photos/brain.jpg | Popular Science Monthly, т. 46 | общественное достояние |
| photos/sputnik.jpg | NSSDC / NASA | общественное достояние |
| photos/earth_night.jpg | DMSP, NASA GSFC | общественное достояние |
| photos/a320_takeoff_svo.jpg | Sergey Korovkin 84, Aeroflot Airbus A320-200 VP-BLR taking off SVO, Wikimedia Commons | CC BY-SA 4.0 |
| photos/thinker_plaster.jpg | «Мыслитель» О. Родена (гипс), MAMC Страсбург, Rodin-Le Penseur-Strasbourg.jpg, Wikimedia Commons | общественное достояние |
| photos/licey27_logo.png | licey27.ru (эмблема лицея, 150 px) | знак лицея |
| photos/astronaut_ffinal.png | из `XI FFINAL.pdf` | — |
| icons/*.svg | Simple Icons | CC0 |
| icons/aeroflot.svg, dvizhenie-pervyh.svg | `public/brand` (Commons) | товарные знаки владельцев |

Фото обработаны в точечную печать / ASCII (производные работы под теми же лицензиями) — на слайде A5 указаны источники.
