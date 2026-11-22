/**
 * Генератор эталонного SQLite-снапшота для офлайн-стенда LineOps Desktop.
 * Файл сохраняется в server/seed/stand_demo.db и автоматически вшивается
 * в AppImage, tar.gz и Windows zip.
 *
 * При первом холодном запуске на чистой машине жюри без интернета база
 * копируется в userData, предоставляя сразу предзаполненный перрон SVO,
 * активную смену SVO-DEMO, склады АК-1/АК-4 и учетные записи.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../../server/store.mjs';
import { hashPassword } from '../../server/auth.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '../..');
const SEED_DIR = path.join(ROOT, 'server/seed');
const DB_PATH = path.join(SEED_DIR, 'stand_demo.db');

async function main() {
  fs.mkdirSync(SEED_DIR, { recursive: true });
  if (fs.existsSync(DB_PATH)) {
    fs.unlinkSync(DB_PATH);
  }

  console.log(`[Seed Generator] Создание эталонного снапшота: ${DB_PATH}`);
  const store = openStore(DB_PATH);

  // 1. Учетные записи
  store.putUser('dispatcher', hashPassword('demo'), 'DISPATCHER');
  store.putUser('chief', hashPassword('demo'), 'SHIFT_LEAD');
  store.putUser('lineops', hashPassword('lineops'), 'SHIFT_LEAD');

  // 2. Метаданные стенда
  store.meta('engineer_pin', () => '7788');
  store.meta('stand_seeded', () => '1');
  store.meta('stand_created_at', () => String(Date.now()));

  // 3. Импорт вычислительного ядра и генерация снимка перрона SVO
  const engineModule = await import(path.join(ROOT, 'server/build/engine.mjs'));
  const { ShiftEngine } = engineModule;
  const engine = new ShiftEngine();

  const now = Date.now();
  const roomCode = 'SVO-DEMO';

  // 4. Регистрация демонстрационной комнаты
  store.createRoom(roomCode, now, null);
  store.touchRoom(roomCode, now);

  // 5. Сохранение снимка состояния смены
  const snapshot = engine.snapshot();
  store.saveSnapshot(now, 0, snapshot, 20, roomCode);

  // 6. Добавление событий для правдоподобной картины аудита
  store.addEvent(now - 120000, 'system', 'stand_seed_init', { airfield: 'SVO', terminal: 'B/C' }, roomCode);
  store.addEvent(now - 60000, 'dispatcher', 'shift_opened', { shiftId: roomCode, mode: 'SVO' }, roomCode);
  store.addEvent(now - 30000, 'chief', 'crew_dispatched', { crew: 'B1-07', stand: '114', aircraft: 'RA-73105' }, roomCode);

  // 7. Добавление оперативных сообщений в чат LineTime
  store.addChatMessage(roomCode, {
    id: 'msg-seed-1',
    senderId: 'SYSTEM',
    senderName: 'LineOps Dispatch',
    senderRole: 'DISPATCHER',
    stand: '114',
    tail: 'RA-73105',
    recipientId: 'all',
    text: 'Смена SVO-DEMO открыта. Перрон Терминалов B/C активен. Режим ЗИП: Шаттл АК-1 включён.',
    timestamp: now - 50000
  });

  store.addChatMessage(roomCode, {
    id: 'msg-seed-2',
    senderId: 'B1-07',
    senderName: 'Иванов А. (B1)',
    senderRole: 'WORKER',
    stand: '114',
    tail: 'RA-73105',
    recipientId: 'all',
    text: 'Бригада B1 прибыла на стоянку 114 к борту RA-73105. Начинаем оперативный осмотр ВС.',
    timestamp: now - 20000
  });

  store.addChatMessage(roomCode, {
    id: 'msg-seed-3',
    senderId: 'CHIEF',
    senderName: 'Начальник смены',
    senderRole: 'SHIFT_LEAD',
    stand: '114',
    tail: 'RA-73105',
    recipientId: 'all',
    text: 'Принято. В случае дефекта по гидросистеме блок LRU резервируется на складе АК-1, подвоз шаттлом 8 мин.',
    timestamp: now - 5000
  });

  store.close();
  const stat = fs.statSync(DB_PATH);
  console.log(`[Seed Generator] Готово: ${DB_PATH} (${(stat.size / 1024).toFixed(1)} KB)`);
}

main().catch(err => {
  console.error('[Seed Generator] Сбой:', err);
  process.exit(1);
});
