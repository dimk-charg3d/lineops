#!/usr/bin/env node
/**
 * Публичный порт на VPS → обратный SSH-туннель ноутбука. Только перекладывает байты: шифрование
 * и проверка ключа остаются между телефоном и узлом LineProxy на ноутбуке, VPS содержимого не видит.
 * Ноутбук выключен — соединение просто закрывается.
 *   node tcp-forward.mjs <публичный_порт> <порт_туннеля>
 */
import net from 'node:net';

const [listenPort, targetPort] = process.argv.slice(2).map(Number);
if (!listenPort || !targetPort) {
  console.error('нужно: <публичный_порт> <порт_туннеля>');
  process.exit(2);
}

const server = net.createServer(client => {
  const target = net.connect(targetPort, '127.0.0.1');
  const drop = () => { client.destroy(); target.destroy(); };
  client.on('error', drop).on('close', drop);
  target.on('error', drop).on('close', drop);
  client.pipe(target);
  target.pipe(client);
});
server.listen(listenPort, '0.0.0.0', () => console.log(`порт ${listenPort} -> 127.0.0.1:${targetPort}`));
