// Страница по QR-коду: без сборки и без входа, поэтому открывается мгновенно и на слабой связи.
// Сообщение попадает к диспетчеру; вызов создаёт он, инженера и AOG отсюда назначить нельзя.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var ERRORS = {
    room_closed: 'Смена не найдена. Уточните код в диспетчерской.',
    too_many_requests: 'Слишком много запросов. Подождите минуту.',
    bad_text: 'Опишите неисправность хотя бы парой слов.',
    bad_tail: 'Бортовой номер: только буквы, цифры и дефис.',
    unknown_stand: 'Выберите стоянку из списка.'
  };
  var room = (new URLSearchParams(location.search).get('room') || '').toUpperCase();
  var sentId = null, timer = null;

  function api(path, init) {
    return fetch(path, init).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (json) {
        if (!res.ok) throw new Error(json.error || 'network');
        return json;
      });
    });
  }
  function showError(e) {
    $('error').textContent = ERRORS[e.message] || 'Нет связи. Текст сохранён здесь, попробуйте ещё раз.';
    $('error').hidden = false;
  }
  function loadStands() {
    $('error').hidden = true;
    return api('api/requests/form?room=' + encodeURIComponent(room)).then(function (r) {
      var select = $('stand');
      select.textContent = '';
      select.add(new Option('Выберите стоянку', ''));
      r.stands.forEach(function (s) { select.add(new Option(s.label, s.id)); });
    }).catch(function (e) {
      $('stand').textContent = '';
      $('stand').add(new Option('Нет списка стоянок', ''));
      showError(e);
    });
  }
  function statusText(s) {
    if (s.status === 'NEW') return 'Сообщение у диспетчера, ждёт разбора.';
    if (s.status === 'REJECTED') return 'Диспетчер отклонил сообщение' + (s.rejectReason ? ': ' + s.rejectReason : '') + '.';
    if (s.call && s.call.status === 'COMPLETED') return 'Работы завершены.';
    return s.call && s.call.engineerAssigned ? 'Вызов создан, инженер назначен.' : 'Вызов создан, подбираем инженера.';
  }
  function poll() {
    api('api/requests/status?room=' + encodeURIComponent(room) + '&id=' + encodeURIComponent(sentId))
      .then(function (s) { $('status').textContent = statusText(s); })
      .catch(function () { /* нет связи: остаётся последнее известное, следующий опрос обновит */ });
  }

  if (room) loadStands();
  else {
    $('roomField').hidden = false;
    $('stand').textContent = '';
    $('stand').add(new Option('Сначала введите код смены', ''));
    $('room').addEventListener('change', function () { room = $('room').value.trim().toUpperCase(); if (room) loadStands(); });
  }
  $('form').addEventListener('submit', function (e) {
    e.preventDefault();
    $('send').disabled = true;
    $('error').hidden = true;
    api('api/requests', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ room: room, source: $('source').value, standId: $('stand').value, tailNumber: $('tail').value.trim(), text: $('text').value })
    }).then(function (r) {
      sentId = r.id;
      $('form').hidden = true;
      $('done').hidden = false;
      $('status').textContent = statusText({ status: 'NEW' });
      timer = setInterval(poll, 4000);
    }).catch(showError).then(function () { $('send').disabled = false; });
  });
  $('again').addEventListener('click', function () {
    clearInterval(timer);
    $('text').value = '';
    $('done').hidden = true;
    $('form').hidden = false;
  });
})();
