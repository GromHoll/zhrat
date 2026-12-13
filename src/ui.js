const DIALOG_TTL_MS = 15 * 60000;
const PAGE_SIZE = 5;
const MAX_COMMENT = 500;
const HELP = [
  'Для записи нажмите кнопку с объёмом или введите /feed 90.',
  'С комментарием: /feed 90 | После прогулки',
  'Задним числом: /feed 90 2026-01-15 03:20 | Комментарий',
  'Время укажите по часовому поясу из /settings.',
  'Для правки выберите запись в /history. /cancel отменяет текущий ввод.',
  '/status — главная, /stats — статистика, /csv — выгрузка.'
].join('\n');

function keyboard(settings) {
  const volumes = settings.volumes.map(volume => volume + ' мл');
  const volumeRows = [];
  for (let i = 0; i < volumes.length; i += 4) volumeRows.push(volumes.slice(i, i + 4));
  return {
    keyboard: [['Главная', 'История', 'Статистика', 'Настройки'], ...volumeRows, ['Другой объём']],
    resize_keyboard: true,
    is_persistent: true
  };
}

function localTime(time, context, pattern = 'dd.MM.yyyy HH:mm') {
  return context.format(time, context.settings.zone, pattern);
}

function displayName(users, id) {
  const user = users.find(user => user.telegram_user_id === id);
  return user && user.display_name ? user.display_name : 'Родитель';
}

function minutesText(minutes) {
  const whole = Math.max(0, Math.floor(minutes));
  return whole < 60 ? whole + ' мин' : Math.floor(whole / 60) + ' ч ' + whole % 60 + ' мин';
}

function home(store, context) {
  const rows = liveFeedings(store);
  const latest = rows[0];
  if (!latest) return 'Кормлений пока нет. Для быстрой записи нажмите кнопку с объёмом.';
  const fedAt = Date.parse(latest.fed_at_utc);
  const due = dueTime(latest, context.settings);
  const recent = metrics(rows.filter(row => Date.parse(row.fed_at_utc) >= context.now - DAY_MS &&
    Date.parse(row.fed_at_utc) <= context.now));
  const author = displayName(store.list('Users'), latest.created_by);
  const lines = [
    'Последнее кормление — ' + localTime(fedAt, context) + ', ' + latest.volume_ml + ' мл, ' + author,
    'Прошло ' + minutesText((context.now - fedAt) / MINUTE_MS),
    'Расчётное время следующего — ' + localTime(due, context),
    'За последние 24 часа — ' + recent.total + ' мл, записей ' + recent.count
  ];
  if (due < context.now) lines.splice(3, 0, 'Просрочка — ' + minutesText((context.now - due) / MINUTE_MS));
  return lines.join('\n');
}

function history(store, context, page) {
  const rows = liveFeedings(store);
  if (!rows.length) return 'Кормлений пока нет.';
  const count = Math.ceil(rows.length / PAGE_SIZE);
  if (page > count) return 'Такой страницы нет. Откройте /history.';
  const users = store.list('Users');
  const lines = ['История · ' + page + ' из ' + count];
  let day;
  for (const row of rows.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)) {
    const time = Date.parse(row.fed_at_utc);
    const date = localTime(time, context, 'dd.MM.yyyy');
    if (date !== day) lines.push('\n' + date);
    day = date;
    lines.push(localTime(time, context, 'HH:mm') + ' · ' + row.volume_ml + ' мл · ' +
      displayName(users, row.created_by) + (row.comment ? '\n' + row.comment : '') +
      '\n/edit_' + row.id);
  }
  if (page > 1) lines.push('\nНазад /history_' + (page - 1));
  if (page < count) lines.push('Дальше /history_' + (page + 1));
  return lines.join('\n');
}

function statistics(store, context, period) {
  const stats = summarize(liveFeedings(store), context.now, context.settings.zone, context.format);
  if (period) {
    return ['Итоги за ' + period + ' дн., включая сегодня', ...stats.days.slice(0, period)
      .map(day => day.date + ' · ' + day.total + ' мл · записей ' + day.count)].join('\n');
  }
  function line(label, value) {
    return [label + ' — ' + value.total + ' мл, записей ' + value.count,
      'Средний объём — ' + (value.meanVolume === null ? '—' : value.meanVolume + ' мл'),
      'Средний интервал — ' + (value.meanInterval === null ? '—' : minutesText(value.meanInterval))].join('\n');
  }
  return line('Последние 24 часа', stats.recent) + '\n\n' + line('Сегодня', stats.today) +
    '\n\nПо дням · /stats_7 · /stats_30';
}

function settingsText(settings, user) {
  const onOff = value => value ? 'вкл.' : 'выкл.';
  return [
    'Общие настройки',
    'Интервал — ' + settings.interval + ' мин · /interval ' + settings.interval,
    'Отсрочка — ' + settings.snooze + ' мин · /snooze_minutes ' + settings.snooze,
    'Часовой пояс — ' + settings.zone + ' · /timezone ' + settings.zone,
    'Быстрые объёмы — ' + settings.volumes.join(', ') + ' мл · /volumes ' + settings.volumes.join(' '),
    'Повтор через 60 минут — ' + onOff(settings.repeat) + ' · /repeat',
    '\nВаши настройки',
    'Напоминания — ' + onOff(user.notifications_enabled) + ' · /notifications',
    'Извещения о записях второго родителя — ' + onOff(user.partner_updates_enabled) + ' · /partner'
  ].join('\n');
}

function privateIdentity(message) {
  if (!message || !message.chat || !message.from) return null;
  const id = message.from.id;
  if (message.chat.type !== 'private' || !Number.isSafeInteger(id) ||
      id <= 0 || message.chat.id !== id || message.from.is_bot) return null;
  return String(id);
}

function telegramName(from) {
  const name = [from.first_name, from.last_name].filter(Boolean).join(' ')
    .replace(/[\p{Cc}\p{Cf}]/gu, ' ').trim();
  return [...name].slice(0, 60).join('') || 'Родитель';
}

function parseFeed(args, context) {
  const match = /^(\d+)(?:\s+(\d{4}-\d{2}-\d{2} [0-2]\d:[0-5]\d))?(?:\s*\|([\s\S]*))?$/.exec(args);
  if (!match) return null;
  const volume = positiveInteger(match[1]);
  const time = match[2] ? parseLocalTime(match[2], context.settings.zone, context.format) : context.messageDate;
  const comment = (match[3] || '').trim();
  if (!volume || time === null || time < 0 || time > context.messageDate || comment.length > MAX_COMMENT) return null;
  return { volume, time, comment };
}

function handleMessage(store, update, userId, dependencies) {
  const message = update.message;
  const now = dependencies.now();
  const context = {
    userId, now, updateId: update.update_id, messageDate: message.date * 1000,
    settings: readSettings(store), format: dependencies.format
  };
  const chatId = String(message.chat.id);
  const input = message.text.trim();
  const command = /^(\/[a-z0-9_]+)(?:@([A-Za-z0-9_]+))?(?:\s+([\s\S]+))?$/i.exec(input);
  const botName = (dependencies.botName || '').toLowerCase();
  if (command && command[2] && command[2].toLowerCase() !== botName) return [];
  const key = command ? command[1].toLowerCase() : input;
  const args = command && command[3] ? command[3].trim() : '';
  let user = store.list('Users').find(row => row.telegram_user_id === userId);
  const reply = (text, withKeyboard = false) => [{
    type: 'text', chatId, text, ...(withKeyboard ? { keyboard: keyboard(context.settings) } : {})
  }];
  const select = (kind, extra = {}) => store.setDialog(userId,
    { kind, expires: context.messageDate + DIALOG_TTL_MS, ...extra });
  const clear = () => store.setDialog(userId, null);
  const refreshedHome = () => home(store, { ...context, settings: readSettings(store) });

  if (key === '/start') {
    user = {
      telegram_user_id: userId, chat_id: chatId, display_name: telegramName(message.from),
      notifications_enabled: user ? user.notifications_enabled : true,
      partner_updates_enabled: user ? user.partner_updates_enabled : false,
      created_at_utc: user ? user.created_at_utc : iso(now)
    };
    store.put('Users', user);
    clear();
    return reply('ЖРАТ! · Журнал кормлений\n\n' + refreshedHome(), true);
  }
  if (!user) return reply('Для начала отправьте /start.');
  if (key === '/cancel') {
    clear();
    return reply('Ввод отменён.', true);
  }
  let dialog = store.getDialog(userId);
  const expired = dialog && context.messageDate >= dialog.expires;
  if (expired) { clear(); dialog = null; }

  function record(data) {
    const { row, duplicate, alreadySaved } = saveFeeding(store, context, data);
    clear();
    if (alreadySaved) return [];
    const warning = duplicate ? '\nЕсть похожая запись второго родителя. Обе записи сохранены. Проверьте /history.' : '';
    const replies = reply('Записано — ' + row.volume_ml + ' мл.' + warning + '\n\n' + refreshedHome(), true);
    for (const partner of store.list('Users')) {
      if (partner.telegram_user_id !== userId && dependencies.allowed.has(partner.telegram_user_id) &&
          partner.chat_id && partner.partner_updates_enabled) {
        replies.push({ type: 'text', chatId: partner.chat_id, text: user.display_name + ' · ' +
          row.volume_ml + ' мл · ' + localTime(data.time, context) });
      }
    }
    return replies;
  }

  const quickVolume = /^(\d+) мл$/.exec(key);
  if (quickVolume && context.settings.volumes.includes(Number(quickVolume[1]))) {
    return record({ volume: Number(quickVolume[1]), time: context.messageDate });
  }

  if (key === '/feed' && args) {
    const data = parseFeed(args, context);
    return data ? record(data) : reply('Проверьте объём, дату и комментарий.\n' + HELP);
  }
  if (key === '/feed' || key === 'Другой объём') {
    select('volume');
    return reply('Введите объём в мл целым числом. Отмена — /cancel.');
  }
  if (key === '/help') return reply(HELP, true);
  if (key === '/status' || key === 'Главная') return reply(refreshedHome(), true);
  if (key === '/history' || key === 'История' || /^\/history_\d+$/.test(key)) {
    const page = key.startsWith('/history_') ? positiveInteger(key.slice(9)) : 1;
    return reply(page ? history(store, context, page) : 'Откройте /history.');
  }
  if (key === '/stats' || key === 'Статистика' || /^\/stats_(7|30)$/.test(key)) {
    return reply(statistics(store, context, Number(key.split('_')[1]) || null));
  }
  if (key === '/csv') {
    return [{ type: 'csv', chatId, content: feedingCsv(liveFeedings(store), store.list('Users'),
      context.settings, context.format) }];
  }
  if (key === '/settings' || key === 'Настройки') return reply(settingsText(context.settings, user));
  if (key === '/partner' || key === '/notifications') {
    const field = key === '/partner' ? 'partner_updates_enabled' : 'notifications_enabled';
    user = { ...user, [field]: !user[field] };
    store.put('Users', user);
    return reply(settingsText(context.settings, user));
  }
  if (['/interval', '/snooze_minutes', '/volumes', '/timezone', '/repeat'].includes(key)) {
    return updateSettings(store, context, user, key, args, reply);
  }
  if (/^\/snooze_\d+$/.test(key)) {
    const revision = positiveInteger(key.slice(8));
    const { settings } = context;
    const latest = liveFeedings(store)[0];
    const due = dueTime(latest, settings);
    const delivery = latest && store.list('ReminderDeliveries').some(row => row.feeding_id === latest.id &&
      row.revision === revision && row.recipient_id === userId &&
      ['sent', 'uncertain', 'sending'].includes(row.status));
    if (!latest || settings.schedule.revision !== revision || due > now || !delivery) {
      return reply('Это напоминание уже неактуально.\n\n' + refreshedHome());
    }
    reviseSchedule(store, settings, now + settings.snooze * MINUTE_MS);
    return reply('Напоминание отложено для обоих родителей.\n\n' + refreshedHome());
  }

  const selected = /^\/edit_(f[0-9a-z]+_[0-9a-z]+)$/.exec(key);
  if (selected) {
    const row = liveFeedings(store).find(item => item.id === selected[1]);
    if (!row) return reply('Запись недоступна. Откройте /history.');
    select('edit', { id: row.id, updatedAt: row.updated_at_utc });
    return reply(localTime(Date.parse(row.fed_at_utc), context) + ' · ' + row.volume_ml + ' мл\n' +
      'Изменить /edit_volume · /edit_time · /edit_comment\nУдалить /delete · Отмена /cancel');
  }
  if (dialog && dialog.kind === 'volume' && !command) {
    const volume = positiveInteger(input);
    return volume ? record({ volume, time: context.messageDate }) : reply('Введите целое число больше нуля.');
  }
  if (dialog && dialog.id) {
    const result = respondToEdit(store, context, dialog, key, input, select, clear, reply, refreshedHome);
    if (result) return result;
  }
  return reply(expired ? 'Время ввода истекло. Начните заново.' : 'Выберите действие на клавиатуре или откройте /help.', true);
}

function updateSettings(store, context, user, key, args, reply) {
  const { settings } = context;
  let name;
  let value;
  switch (key) {
    case '/interval':
    case '/snooze_minutes':
      name = key === '/interval' ? 'interval' : 'snooze';
      value = positiveInteger(args);
      if (!value || value > 10080) return reply('Введите от 1 до 10 080 минут после ' + key + '.');
      break;
    case '/volumes':
      name = 'volumes';
      value = args.split(/[\s,]+/).map(positiveInteger);
      if (value.length > 8 || value.some(n => !n) || new Set(value).size !== value.length) {
        return reply('Укажите от 1 до 8 разных целых объёмов, например /volumes 60 90 120 150.');
      }
      break;
    case '/timezone':
      name = 'zone';
      if (!TIME_ZONES.has(args)) {
        return reply('Укажите часовой пояс IANA, например /timezone Europe/Moscow.');
      }
      value = args;
      break;
    case '/repeat':
      name = 'repeat';
      value = !settings.repeat;
      break;
  }
  if (JSON.stringify(value) !== JSON.stringify(settings[name])) {
    writeSetting(store, name, value);
    if (name === 'interval') reviseSchedule(store, settings);
  }
  context.settings = readSettings(store);
  return reply(settingsText(context.settings, user), true);
}

function respondToEdit(store, context, dialog, key, input, select, clear, reply, refreshedHome) {
  const row = liveFeedings(store).find(item => item.id === dialog.id);
  if (!row || row.updated_at_utc !== dialog.updatedAt) {
    clear();
    return reply('Запись изменилась. Выберите её заново в /history.');
  }
  const actions = {
    '/edit_volume': ['editVolume', 'Введите новый объём в мл.'],
    '/edit_time': ['editTime', 'Введите местное время в формате ГГГГ-ММ-ДД ЧЧ:ММ.'],
    '/edit_comment': ['editComment', 'Введите комментарий или /clear_comment.'],
    '/delete': ['delete', 'Удалить эту запись из журнала? Подтвердите /confirm_delete или отмените /cancel.']
  };
  const action = Object.prototype.hasOwnProperty.call(actions, key) ? actions[key] : null;
  if (action) {
    select(action[0], { id: row.id, updatedAt: row.updated_at_utc });
    return reply(action[1]);
  }
  let changes;
  switch (dialog.kind) {
    case 'editVolume': {
      const volume = positiveInteger(input);
      if (!volume) return reply('Введите целое число больше нуля.');
      changes = { volume_ml: volume };
      break;
    }
    case 'editTime': {
      const time = parseLocalTime(input, context.settings.zone, context.format);
      if (time === null || time < 0 || time > context.messageDate) {
        return reply('Укажите однозначное местное время в прошлом. Формат ГГГГ-ММ-ДД ЧЧ:ММ.');
      }
      changes = { fed_at_utc: iso(time) };
      break;
    }
    case 'editComment':
      if (input.length > MAX_COMMENT) return reply('Комментарий должен быть не длиннее 500 символов.');
      changes = { comment: key === '/clear_comment' ? '' : input };
      break;
    case 'delete':
      if (key !== '/confirm_delete') return reply('Подтвердите /confirm_delete или отмените /cancel.');
      changes = { deleted_at_utc: iso(context.now) };
      break;
    default:
      return null;
  }
  changeFeeding(store, context, row, changes);
  clear();
  return reply((changes.deleted_at_utc ? 'Запись удалена.' : 'Запись изменена.') +
    '\n\n' + refreshedHome(), true);
}
