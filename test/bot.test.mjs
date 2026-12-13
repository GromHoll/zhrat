import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { createContext, runInContext } from 'node:vm';
import { parse } from 'acorn';

const sourceDir = new URL('../src/', import.meta.url);
const gas = createContext({ console: { log() {}, warn() {}, error() {} } });
const sources = readdirSync(sourceDir).filter(name => name.endsWith('.js'))
  .map(name => ({ name, code: readFileSync(new URL(name, sourceDir), 'utf8') }));
for (const { name, code } of sources) {
  runInContext(code, gas, { filename: name });
}
test('код для Apps Script использует синтаксис ECMAScript 2019', () => {
  for (const { name, code } of sources) {
    assert.doesNotThrow(() => parse(code, { ecmaVersion: 2019 }), name);
  }
});
const { pollingTick, initializeSheets, sheetStore, parseLocalTime, summarize, telegramApi,
  checkPollingBot, setup, tick, stopPolling, beginIdentification, showIdentification } = gas;
const TelegramError = runInContext('TelegramError', gas);
const columns = runInContext('SHEET_COLUMNS', gas);
const minute = 60_000;
const day = 24 * 60 * minute;
const base = Date.parse('2026-03-05T20:55:00Z');

function formatter(time, timeZone, pattern) {
  const values = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    hourCycle: 'h23', timeZoneName: 'longOffset'
  }).formatToParts(new Date(time)).map(part => [part.type, part.value]));
  return pattern.replace(/yyyy|MM|dd|HH|mm|Z/g, token => ({
    yyyy: values.year, MM: values.month, dd: values.day, HH: values.hour, mm: values.minute,
    Z: values.timeZoneName.replace('GMT', '').replace(':', '') || '+0000'
  })[token]);
}

function fakeProperties() {
  const map = new Map();
  return {
    getProperty: key => map.get(key) ?? null,
    setProperty(key, value) { map.set(key, value); },
    setProperties(object) { for (const [key, value] of Object.entries(object)) map.set(key, value); },
    deleteProperty(key) { map.delete(key); }
  };
}

function fixture() {
  const data = Object.fromEntries(Object.keys(columns).map(name => [name, new Map()]));
  const properties = fakeProperties();
  properties.setProperty('nextProcessedPrune', String(base + day));
  const state = {
    now: base, nextId: 1, queue: [], replies: [], offsets: [], logs: [], reads: [], failPut: () => {},
    sendError: () => null, pollError: null
  };
  const store = {
    list(name) {
      state.reads.push(name);
      return [...data[name].values()];
    },
    put(name, row) {
      state.failPut(name, row);
      data[name].set(row[columns[name][0]], structuredClone(row));
    },
    pruneProcessed(cutoff, limit) {
      const rows = [...data.ProcessedUpdates.values()].filter(row => Date.parse(row.processed_at_utc) < cutoff);
      for (const row of rows.slice(0, limit)) data.ProcessedUpdates.delete(row.update_id);
      return rows.length >= limit;
    }
  };
  const dependencies = {
    now: () => state.now, format: formatter, allowed: new Set(['101', '202']), botName: 'example_test_bot',
    log: message => state.logs.push(message),
    api: {
      getUpdates(offset, limit) {
        state.offsets.push(offset);
        if (state.pollError) throw state.pollError;
        return state.queue.filter(update => update.update_id >= offset).slice(0, limit);
      },
      send(message) {
        const error = state.sendError(message);
        if (error) throw error;
        state.replies.push(message);
      }
    }
  };
  const run = () => pollingTick(store, properties, dependencies);
  function enqueue(text, user = 101, options = {}) {
    const update = {
      update_id: options.id ?? state.nextId++,
      message: { date: Math.floor((options.sentAt ?? state.now) / 1000), text,
        from: { id: user, first_name: 'Тест ' + user },
        chat: { type: options.type ?? 'private', id: user } }
    };
    state.queue.push(update);
    return update;
  }
  function send(text, user, options) {
    enqueue(text, user, options);
    run();
    return state.replies.at(-1);
  }
  function register() {
    enqueue('/start', 101);
    enqueue('/start', 202);
    run();
    state.replies.length = 0;
  }
  return { data, properties, state, store, run, enqueue, send, register };
}

test('отбрасывает постороннего, группы и нетекстовые события до чтения данных', () => {
  const f = fixture();
  f.properties.setProperty('nextReminderCheck', 'idle');
  f.enqueue('/csv', 303);
  f.enqueue('/status', 101, { type: 'group' });
  f.enqueue(undefined, 202);
  f.run();
  assert.deepEqual(f.state.replies, []);
  assert.deepEqual(f.state.reads, []);
  assert.equal(f.properties.getProperty('lastUpdateOffset'), '4');
});

test('двое родителей видят общий журнал; запись использует время события', () => {
  const f = fixture();
  f.register();
  f.send('/partner', 202);
  f.state.replies.length = 0;
  f.send('90 мл', 101, { sentAt: base - 4 * minute });
  const [row] = f.data.Feedings.values();
  assert.equal(row.fed_at_utc, new Date(base - 4 * minute).toISOString());
  assert.equal(row.created_at_utc, new Date(base).toISOString());
  assert.match(f.state.replies[0].text, /Записано — 90 мл/);
  assert.equal(f.state.replies[0].keyboard.is_persistent, true);
  assert.equal(f.state.replies[1].chatId, '202');
  assert.match(f.send('/status', 202).text, /90 мл, Тест 101/);
});

test('сортирует события и предупреждает о похожей записи, сохраняя обе', () => {
  const f = fixture();
  f.register();
  f.enqueue('120 мл', 101, { id: 8 });
  f.enqueue('120 мл', 202, { id: 7 });
  f.run();
  assert.equal(f.data.Feedings.size, 2);
  assert.equal([...f.data.Feedings.values()][0].source_update_id, 7);
  assert.match(f.state.replies.at(-1).text, /Обе записи сохранены/);
});

test('перезапуск после записи строки воспроизводит план и не дублирует данные', () => {
  const f = fixture();
  f.register();
  f.enqueue('60 мл');
  f.state.failPut = name => { if (name === 'Settings') throw new Error('partial write'); };
  assert.throws(f.run, /partial write/);
  assert.equal(f.data.Feedings.size, 1);
  assert.ok(f.properties.getProperty('pendingUpdate'));
  const original = [...f.data.Feedings.values()][0];
  f.state.failPut = () => {};
  f.state.now += minute;
  f.run();
  assert.equal(f.data.Feedings.size, 1);
  assert.deepEqual([...f.data.Feedings.values()][0], original);
  assert.equal(f.properties.getProperty('pendingUpdate'), null);
  assert.equal(f.properties.getProperty('lastUpdateOffset'), '4');
  assert.equal(JSON.parse(f.data.Settings.get('schedule').value).revision, 2);
  assert.deepEqual(f.state.replies, []);
});

test('повтор после отметки об обработке сохраняет настройки и не отправляет ответ дважды', () => {
  const f = fixture();
  f.register();
  f.enqueue('/notifications');
  const original = f.properties.setProperties;
  f.properties.setProperties = () => { throw new Error('offset unavailable'); };
  assert.throws(f.run, /offset unavailable/);
  assert.equal(f.data.Users.get('101').notifications_enabled, false);
  f.properties.setProperties = original;
  f.run();
  f.run();
  assert.equal(f.data.Users.get('101').notifications_enabled, false);
  assert.equal(f.data.ProcessedUpdates.size, 3);
  assert.equal(f.state.replies.length, 0);
});

test('произвольный объём проверяется, диалог отменяется и истекает', () => {
  const f = fixture();
  f.register();
  f.send('Другой объём');
  assert.match(f.send('1.5').text, /целое число/);
  f.send('/cancel');
  f.send('70');
  assert.equal(f.data.Feedings.size, 0);
  f.send('/feed');
  f.state.now += 16 * minute;
  assert.match(f.send('70').text, /истекло/);
  f.send('/feed');
  f.send('70');
  assert.equal([...f.data.Feedings.values()][0].volume_ml, 70);
});

test('заднее число, комментарий, правки и мягкое удаление', () => {
  const f = fixture();
  f.register();
  assert.match(f.send('/feed 80 2026-02-31 13:15').text, /Проверьте/);
  assert.match(f.send('/feed 80 2026-03-06 09:00').text, /Проверьте/);
  f.send('/feed 80 2026-03-05 13:15 | Ночью');
  const [id] = f.data.Feedings.keys();
  assert.equal(f.data.Feedings.get(id).fed_at_utc, '2026-03-05T10:15:00.000Z');
  assert.match(f.send('/history', 202).text, /Ночью/);
  f.send('/edit_' + id, 202);
  f.send('/edit_volume', 202);
  assert.match(f.send('95', 202).text, /95 мл/);
  f.send('/edit_' + id);
  f.send('/edit_time');
  f.send('2026-03-05 22:00');
  assert.equal(f.data.Feedings.get(id).fed_at_utc, '2026-03-05T19:00:00.000Z');
  f.send('/edit_' + id);
  f.send('/edit_comment');
  f.send('Новая заметка');
  assert.equal(f.data.Feedings.get(id).comment, 'Новая заметка');
  f.send('/edit_' + id);
  f.send('/delete');
  assert.equal(f.data.Feedings.get(id).deleted_at_utc, '');
  f.send('/confirm_delete');
  assert.ok(f.data.Feedings.get(id).deleted_at_utc);
  assert.match(f.send('/status', 202).text, /пока нет/);
});

test('устаревший диалог правки не затирает изменение второго родителя', () => {
  const f = fixture();
  f.register();
  f.send('60 мл');
  const [id] = f.data.Feedings.keys();
  f.send('/edit_' + id);
  f.send('/edit_volume');
  f.send('/edit_' + id, 202);
  f.send('/edit_volume', 202);
  f.send('75', 202);
  assert.match(f.send('88').text, /Запись изменилась/);
  assert.equal(f.data.Feedings.get(id).volume_ml, 75);
});

test('московская полночь, скользящие 24 часа и несуществующее/двойное местное время', () => {
  assert.equal(parseLocalTime('2026-03-29 02:30', 'Europe/Berlin', formatter), null);
  assert.equal(parseLocalTime('2026-10-25 02:30', 'Europe/Berlin', formatter), null);
  assert.equal(parseLocalTime('2026-03-05 23:59', 'Europe/Moscow', formatter),
    Date.parse('2026-03-05T20:59:00Z'));
  const now = Date.parse('2026-03-05T21:15:00Z');
  const rows = [
    { fed_at_utc: '2026-03-04T21:14:59Z', volume_ml: 60 },
    { fed_at_utc: '2026-03-05T20:59:00Z', volume_ml: 90 },
    { fed_at_utc: '2026-03-05T21:00:00Z', volume_ml: 120 }
  ];
  const stats = summarize(rows, now, 'Europe/Moscow', formatter);
  assert.equal(stats.today.total, 120);
  assert.equal(stats.recent.total, 210);
  assert.equal(stats.recent.count, 2);
  assert.equal(stats.recent.meanVolume, 105);
  assert.equal(stats.recent.meanInterval, 1);
  assert.equal(stats.days[1].total, 150);
  assert.equal(stats.days.length, 30);
});

test('история разбита на страницы, а CSV нейтрализует формулы', () => {
  const f = fixture();
  f.register();
  for (let i = 0; i < 6; i++) f.send('/feed 60 | ＝формула "текст"');
  assert.match(f.send('/history').text, /\/history_2/);
  assert.match(f.send('/history_2').text, /2 из 2/);
  const csv = f.send('/csv', 202);
  assert.equal(csv.type, 'csv');
  assert.equal(csv.chatId, '202');
  assert.match(csv.content, /"'＝формула ""текст"""/);
  assert.match(f.send('/stats_7').text, /за 7 дн/);
  assert.match(f.send('/stats_30').text, /за 30 дн/);
});

test('настройки сохраняются, недействительный часовой пояс отклоняется', () => {
  const f = fixture();
  f.register();
  assert.match(f.send('/timezone Europe/Unknown').text, /Укажите часовой пояс/);
  f.send('/timezone America/New_York');
  f.send('/interval 200');
  f.send('/snooze_minutes 12');
  const response = f.send('/volumes 50 80 100 130', 202);
  assert.equal(response.keyboard.keyboard[1].join(','), '50 мл,80 мл,100 мл,130 мл');
  assert.match(f.send('/settings').text, /Интервал — 200 мин/);
  assert.match(f.send('/settings').text, /America\/New_York/);
});

const reminders = f => f.state.replies.filter(reply => reply.text?.includes('напоминание') ||
  reply.text?.startsWith('Напоминание о кормлении'));

test('доставка обоим, общая отсрочка, устаревшие команды и отсутствие повтора по умолчанию', () => {
  const f = fixture();
  f.register();
  f.send('90 мл');
  f.state.now += 180 * minute;
  f.run();
  assert.deepEqual(reminders(f).map(item => item.chatId), ['101', '202']);
  f.run();
  assert.equal(reminders(f).length, 2);
  f.send('/snooze_2', 202);
  f.send('/snooze_2', 101);
  assert.match(f.state.replies.at(-1).text, /уже неактуально/);
  f.state.now += 14 * minute;
  f.run();
  assert.equal(f.data.ReminderDeliveries.size, 2);
  f.state.now += minute;
  f.run();
  assert.equal(f.data.ReminderDeliveries.size, 4);
  f.state.now += 60 * minute;
  f.run();
  assert.equal(f.data.ReminderDeliveries.size, 4);
});

test('входящее кормление и накопившаяся очередь обрабатываются перед напоминаниями', () => {
  const f = fixture();
  f.register();
  f.send('90 мл');
  f.state.now += 180 * minute;
  for (let i = 0; i < 20; i++) f.enqueue('/status');
  f.enqueue('60 мл', 202);
  assert.equal(f.run(), 'backlog');
  assert.equal(f.data.ReminderDeliveries.size, 0);
  assert.equal(f.run(), 'ok');
  assert.equal(f.data.ReminderDeliveries.size, 0);
  assert.equal(f.data.Feedings.size, 2);
});

test('обрабатывает 429 с retry_after, отключённый получатель не получает напоминание', () => {
  const f = fixture();
  f.register();
  f.send('/notifications', 202);
  f.send('90 мл');
  f.state.now += 180 * minute;
  f.state.sendError = () => new TelegramError(429, 120);
  f.run();
  const [retry] = f.data.ReminderDeliveries.values();
  assert.equal(retry.status, 'retry');
  assert.equal(retry.recipient_id, '101');
  f.state.sendError = () => null;
  f.state.now += minute;
  f.run();
  assert.equal(reminders(f).length, 0);
  f.state.now += minute;
  f.run();
  assert.equal(reminders(f).length, 1);
  assert.equal(f.data.ReminderDeliveries.get(retry.reminder_key).attempts, 2);
});

test('неизвестный результат и прерванная отправка не повторяются', () => {
  const f = fixture();
  f.register();
  f.send('90 мл');
  f.state.now += 180 * minute;
  f.state.sendError = reply => reply.chatId === '101' ? new TelegramError('transport') : null;
  f.state.failPut = (name, row) => {
    if (name === 'ReminderDeliveries' && row.status === 'sent') throw new Error('interrupted');
  };
  assert.throws(f.run, /interrupted/);
  f.state.failPut = () => {};
  f.run();
  assert.equal(reminders(f).length, 1);
  assert.deepEqual([...f.data.ReminderDeliveries.values()].map(item => item.status), ['uncertain', 'uncertain']);
});

test('опциональный повтор возникает один раз; пустой цикл не читает таблицу', () => {
  const f = fixture();
  f.register();
  f.state.reads.length = 0;
  f.run();
  assert.deepEqual(f.state.reads, []);
  f.send('/repeat');
  f.send('90 мл');
  f.state.now += 180 * minute;
  f.run();
  f.state.now += 60 * minute;
  f.run();
  f.state.now += 180 * minute;
  f.run();
  assert.equal(f.data.ReminderDeliveries.size, 4);
});

test('при 429 на getUpdates ждёт и возобновляет поллинг', () => {
  const f = fixture();
  f.state.pollError = new TelegramError(429, 120);
  assert.equal(f.run(), 'backoff');
  f.state.pollError = null;
  f.state.now += minute;
  assert.equal(f.run(), 'backoff');
  assert.deepEqual(f.state.offsets, [0]);
  f.state.now += minute;
  assert.equal(f.run(), 'ok');
});

test('при простое сбрасывает старый offset и чистит устаревший журнал', () => {
  const f = fixture();
  f.enqueue('/start', 101, { id: 2000 });
  f.run();
  f.state.queue = [];
  f.state.now += 7 * day;
  f.enqueue('/start', 202, { id: 500 });
  f.run();
  assert.equal(f.state.offsets.at(-1), 0);
  assert.equal(f.properties.getProperty('lastUpdateOffset'), '501');
  assert.deepEqual([...f.data.ProcessedUpdates.keys()], [500]);
});

function fakeSpreadsheet() {
  const sheets = new Map();
  return {
    getId: () => 'fake-spreadsheet',
    getSheetByName: name => sheets.get(name) ?? null,
    insertSheet(name) {
      const fixture = { cells: [], maxRows: 10, frozen: 0 };
      const sheet = {
        fixture,
        getLastRow: () => fixture.cells.length,
        getLastColumn: () => Math.max(0, ...fixture.cells.map(row => row.length)),
        getMaxRows: () => fixture.maxRows,
        setFrozenRows: value => { fixture.frozen = value; },
        insertRowsAfter: (_index, length) => { fixture.maxRows += length; },
        deleteRows: (index, length) => fixture.cells.splice(index - 1, length),
        getRange(row, column, height, width) {
          return {
            getValues: () => Array.from({ length: height }, (_, r) =>
              Array.from({ length: width }, (_, c) => fixture.cells[row - 1 + r]?.[column - 1 + c] ?? '')
            ),
            setValues(values) {
              for (const [r, valueRow] of values.entries()) {
                const dest = fixture.cells[row - 1 + r] ??= [];
                for (const [c, cell] of valueRow.entries()) {
                  dest[column - 1 + c] = typeof cell === 'string' && cell.startsWith("'") ? cell.slice(1) : cell;
                }
              }
            }
          };
        }
      };
      sheets.set(name, sheet);
      return sheet;
    }
  };
}

function gasFixture() {
  const spreadsheet = fakeSpreadsheet();
  const properties = fakeProperties();
  properties.setProperty('BOT_TOKEN', '123:fake_test_only');
  properties.setProperty('BOT_USERNAME', '@example_test_bot');
  const triggers = [];
  const calls = [];
  const logs = [];
  let queue = [];
  let webhook = '';
  let allowLock = true;
  let nextMinutes;
  Object.assign(gas, {
    console: { log: value => logs.push(value), warn: value => logs.push(value), error: value => logs.push(value) },
    PropertiesService: { getScriptProperties: () => properties },
    SpreadsheetApp: { getActiveSpreadsheet: () => spreadsheet, openById: () => spreadsheet, flush() {} },
    LockService: { getScriptLock: () => ({ tryLock: () => allowLock, releaseLock() {} }) },
    ScriptApp: {
      EventType: { CLOCK: 'CLOCK' },
      getProjectTriggers: () => triggers.slice(),
      deleteTrigger: trigger => triggers.splice(triggers.indexOf(trigger), 1),
      newTrigger(handler) {
        const builder = {
          timeBased: () => builder,
          everyMinutes(minutes) {
            nextMinutes = minutes;
            return builder;
          },
          create() {
            triggers.push({ getHandlerFunction: () => handler, getEventType: () => 'CLOCK' });
          }
        };
        return builder;
      }
    },
    UrlFetchApp: {
      fetch(url, options) {
        const method = url.split('/').at(-1);
        const payload = JSON.parse(options.payload);
        calls.push({ method, payload });
        const responses = {
          getMe: { username: 'example_test_bot', is_bot: true }, getWebhookInfo: { url: webhook },
          getUpdates: queue.filter(update => update.update_id >= payload.offset)
        };
        return { getResponseCode: () => 200,
          getContentText: () => JSON.stringify({ ok: true, result: responses[method] ?? true }) };
      }
    },
    Utilities: { formatDate: (date, zone, pattern) => formatter(+date, zone, pattern),
      getUuid: () => '00000000-1111-2222-3333-444444444444' }
  });
  return { spreadsheet, properties, triggers, logs, calls, setQueue: value => { queue = value; },
    setWebhook: value => { webhook = value; }, setLock: value => { allowLock = value; },
    interval: () => nextMinutes };
}

test('идентификация запрашивает сообщения без продвижения offset и без регистрации', () => {
  const f = gasFixture();
  beginIdentification();
  const code = f.logs.at(-1).split(' ').at(-1);
  f.setQueue([101, 202, 303].map((id, index) => ({
    update_id: index + 10, message: { from: { id }, chat: { id, type: 'private' },
      text: index === 2 ? '/identify другой_код' : '/identify ' + code }
  })));
  showIdentification();
  assert.match(f.logs.at(-1), /101, 202$/);
  assert.equal(f.calls.at(-1).payload.offset, 0);
  assert.equal(f.properties.getProperty('ALLOWED_USER_IDS'), null);
  assert.equal(f.spreadsheet.getSheetByName('Users'), null);
});

test('идемпотентный setup сохраняет данные; остановка касается только tick', () => {
  const f = gasFixture();
  assert.throws(setup, /set_two_numeric_ALLOWED_USER_IDS/);
  f.properties.setProperty('ALLOWED_USER_IDS', '101, 202');
  f.setWebhook('https://example.test/active');
  assert.throws(setup, /active_webhook/);
  assert.equal(f.spreadsheet.getSheetByName('Feedings'), null);
  f.setWebhook('');
  setup();
  assert.equal(f.interval(), 1);
  assert.equal(f.triggers.length, 1);
  const store = sheetStore(() => f.spreadsheet);
  store.put('Settings', { key: 'interval', value: '240' });
  f.setQueue([{ update_id: 1, message: { date: Math.floor(Date.now() / 1000), from: { id: 101 },
    chat: { id: 101, type: 'private' }, text: '/start' } }]);
  assert.equal(tick(), 'ok');
  assert.equal(f.calls.at(-1).method, 'sendMessage');
  setup();
  assert.equal(f.triggers.length, 1);
  assert.equal(sheetStore(() => f.spreadsheet).list('Settings').find(row => row.key === 'interval').value, '240');
  assert.equal(sheetStore(() => f.spreadsheet).list('Users').length, 1);
  const calls = f.calls.length;
  f.setLock(false);
  assert.equal(tick(), 'lock_busy');
  assert.equal(f.calls.length, calls);
  f.setLock(true);
  f.triggers.push({ getHandlerFunction: () => 'another', getEventType: () => 'CLOCK' });
  stopPolling();
  assert.deepEqual(f.triggers.map(tr => tr.getHandlerFunction()), ['another']);
});

test('несовместимая таблица защищена от частичной инициализации', () => {
  const f = gasFixture();
  f.spreadsheet.insertSheet('Settings').getRange(1, 1, 1, 1).setValues([['existing value']]);
  assert.throws(() => initializeSheets(f.spreadsheet), /schema_mismatch_Settings/);
  assert.equal(f.spreadsheet.getSheetByName('Feedings'), null);
});

test('адаптер таблицы хранит формулы как литералы и обновляет строку по ID', () => {
  const f = gasFixture();
  initializeSheets(f.spreadsheet);
  const store = sheetStore(() => f.spreadsheet);
  store.put('Users', { telegram_user_id: '0012', chat_id: '0012', display_name: '=TEST()',
    notifications_enabled: true, partner_updates_enabled: false, created_at_utc: '2026-03-05T20:55:00.000Z' });
  const reloaded = sheetStore(() => f.spreadsheet);
  const [user] = reloaded.list('Users');
  assert.equal(user.display_name, '=TEST()');
  assert.equal(user.telegram_user_id, '0012');
  reloaded.put('Users', { ...user, display_name: "'буква" });
  assert.equal(f.spreadsheet.getSheetByName('Users').getLastRow(), 2);
  assert.equal(sheetStore(() => f.spreadsheet).list('Users')[0].display_name, "'буква");
});

test('клиент использует только короткий опрос и удаляет токен из транспортных ошибок', () => {
  const api = telegramApi('123:fake_error_details', (url, opts) => {
    assert.equal(opts.followRedirects, false);
    assert.deepEqual(JSON.parse(opts.payload), { offset: 3, limit: 21, timeout: 0, allowed_updates: ['message'] });
    throw new Error(url);
  });
  assert.throws(() => api.getUpdates(3, 21), { message: 'telegram_transport' });
  assert.throws(() => checkPollingBot({ getMe: () => ({ is_bot: true, username: 'other' }) }, 'expected'),
    /unexpected_bot/);
});

test('даже после очистки журнала повтор исходной записи не затирает правку', () => {
  const f = fixture();
  f.register();
  const update = f.enqueue('90 мл');
  f.run();
  const [id] = f.data.Feedings.keys();
  f.send('/edit_' + id);
  f.send('/edit_volume');
  f.send('85');
  f.data.ProcessedUpdates.clear();
  f.state.queue = [update];
  f.properties.deleteProperty('lastUpdateOffset');
  f.state.replies.length = 0;
  f.run();
  assert.equal(f.data.Feedings.size, 1);
  assert.equal(f.data.Feedings.get(id).volume_ml, 85);
  assert.deepEqual(f.state.replies, []);
});
