// node shoot.mjs <deck_dir> [pdf_path] — PNG каждого слайда в <deck_dir>/png/, PDF из растров, контактные листы
import fs from 'fs';
import path from 'path';
import {execFileSync} from 'child_process';
const PW = ['/home/dmitrij/Projects/SmartKIM/node_modules/playwright/index.mjs', process.env.PLAYWRIGHT_MJS].filter(Boolean).find(p => fs.existsSync(p));
const {chromium} = await import(PW);
const dir = path.resolve(process.argv[2] || '.');
const pdf = process.argv[3];
const b = await chromium.launch({executablePath: '/usr/bin/chromium', args: ['--no-sandbox', '--allow-file-access-from-files']});
const p = await b.newPage({viewport: {width: 1920, height: 1080}});
await p.goto('file://' + dir + '/index.html');
await p.evaluate(() => document.fonts.ready);
await p.waitForTimeout(700);
fs.rmSync(dir + '/png', {recursive: true, force: true});
fs.mkdirSync(dir + '/png', {recursive: true});
const n = await p.evaluate(() => document.querySelectorAll('.s').length);
for (let i = 0; i < n; i++) {
  await p.evaluate(k => document.querySelectorAll('.s').forEach((e, j) => e.style.display = j === k ? '' : 'none'), i);
  await p.waitForTimeout(150);
  await p.screenshot({path: `${dir}/png/s${String(i + 1).padStart(2, '0')}.png`});
}
await b.close();
const py = `
import glob,sys
from PIL import Image
d,pdf=sys.argv[1],sys.argv[2]
fs=sorted(glob.glob(d+'/png/s*.png'))
for k in range(0,len(fs),12):
    m=Image.new('RGB',(1920,1440),'white')
    for i,f in enumerate(fs[k:k+12]): m.paste(Image.open(f).convert('RGB').resize((640,360)),((i%3)*640,(i//3)*360))
    m.save(f'{d}/png/sheet{k//12+1}.png')
if pdf!='-':
    target_fs = fs[:15] if '15' in pdf else fs
    ims=[Image.open(f).convert('RGB') for f in target_fs]
    ims[0].save(pdf,save_all=True,append_images=ims[1:],resolution=96)
`;
execFileSync('python3', ['-c', py, dir, pdf || '-'], {stdio: 'inherit'});
console.log(`${n} slides → ${dir}/png` + (pdf ? `, ${pdf}` : '') + `; contact sheets: png/sheet*.png`);
