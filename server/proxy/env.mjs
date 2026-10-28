// Узел ставится одним файлом без node_modules: нативные ускорители ws (bufferutil, utf-8-validate)
// в такой сборке превращаются в пустые заглушки и ломают первый же кадр. Отключаются ДО загрузки ws:
// этот модуль импортируется первым.
process.env.WS_NO_BUFFER_UTIL = '1';
process.env.WS_NO_UTF_8_VALIDATE = '1';
