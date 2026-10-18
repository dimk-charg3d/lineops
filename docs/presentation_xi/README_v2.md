# Колода LineOps · XI · 15 слайдов + приложение (v2)

PDF: `LineOps_XI_15_v2.pdf` (20 страниц: 15 слайдов + A1–A5). Эталон стиля — `~/Downloads/LineOps_XI.pdf` и `XI FFINAL.pdf`.

## Пересборка
```bash
cd docs/presentation_xi
python3 make_art.py 2>/dev/null; for f in make_art[2-9].py; do python3 $f; done   # арты из photos/ и icons/ → assets/
python3 build.py                                                                  # → out/index.html
PLAYWRIGHT_MJS=/путь/к/playwright/index.mjs node xi_skill/shoot.mjs out LineOps_XI_15_v2.pdf
```
`xi_skill/` — копия библиотеки стиля XI (`xi.py`, `art.py`, шрифты, `shoot.mjs`), чтобы папка была самодостаточной.
Playwright по умолчанию берётся из `~/Projects/SmartKIM/node_modules`.

## Откуда числа
Все цифры считаются в `build.py` из проекта: `docs/Результаты_контрольных_тестов.md` (`npm run report`), `tests.txt` (`npx vitest run`),
`tests_history.json` (прогон vitest на 6 версиях), `ci_runs.json` (`gh api …/actions/runs`), `git` (origin/main).
Экономика — формула из `ECONOMICS_AND_BENCHMARKS.md`, допущения помечены на слайдах.

## Файлы этой колоды и чужие
Другая колода (режим «Презентация» в приложении) лежит здесь же: `build_xi15.py`, `xi_lib.py`, `slides.json`, `index.html`, `make_pdf.py`, `make_ascii.py`, `make_qr.mjs`, `shoot.mjs` — их не трогал.
Моё: `build.py`, `artlib.py`, `make_art2…9.py`, `xi_skill/`, `photos/`, `icons/`, `assets/art_* ascii_* logo_* dots_*`, `ci_runs.json`, `tests*.{json,txt}`, `out/`.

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
