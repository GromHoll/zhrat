const REPEAT_DELAY_MS = 60 * 60000;
const MAX_DELIVERY_ATTEMPTS = 3;

function checkReminders(store, dependencies) {
  const now = dependencies.now();
  const settings = readSettings(store);
  const latest = liveFeedings(store)[0];
  const due = dueTime(latest, settings);
  if (!latest || due === null) return null;
  const recipients = store.list('Users').filter(user => user.notifications_enabled && user.chat_id &&
    dependencies.allowed.has(user.telegram_user_id));
  if (!recipients.length) return null;
  if (due > now) return due;

  const deliveries = new Map(store.list('ReminderDeliveries').map(row => [row.reminder_key, row]));
  let next = Infinity;
  for (const recipient of recipients) {
    const prefix = [latest.id, settings.schedule.revision, recipient.telegram_user_id].join('/');
    const initial = deliveries.get(prefix + '/1');
    const repeat = settings.repeat && initial && initial.status === 'sent';
    const index = repeat ? 2 : 1;
    const key = prefix + '/' + index;
    const previous = deliveries.get(key);
    const scheduled = previous ? Date.parse(previous.scheduled_at_utc) :
      repeat ? Date.parse(initial.sent_at_utc) + REPEAT_DELAY_MS : due;
    if (previous && previous.status === 'sending') {
      store.put('ReminderDeliveries', { ...previous, status: 'uncertain', last_error_code: 'interrupted' });
      continue;
    }
    if (previous && previous.status !== 'retry') continue;
    if (scheduled > now) {
      next = Math.min(next, scheduled);
      continue;
    }
    const delivery = {
      reminder_key: key, feeding_id: latest.id, revision: settings.schedule.revision,
      recipient_id: recipient.telegram_user_id, scheduled_at_utc: iso(scheduled),
      status: 'sending', attempts: (previous ? previous.attempts : 0) + 1, sent_at_utc: '', last_error_code: ''
    };
    store.put('ReminderDeliveries', delivery);
    let error;
    try {
      const local = dependencies.format(Date.parse(latest.fed_at_utc), settings.zone, 'dd.MM.yyyy HH:mm');
      dependencies.api.send({ type: 'text', chatId: recipient.chat_id,
        text: (repeat ? 'Повторное напоминание' : 'Напоминание о кормлении') +
          '\nПоследняя запись — ' + local + ', ' + latest.volume_ml + ' мл.' +
          '\nОтложить на ' + settings.snooze + ' мин для обоих — /snooze_' + settings.schedule.revision });
    } catch (failure) { error = failure; }

    const finishedAt = dependencies.now();
    if (!error) {
      store.put('ReminderDeliveries', { ...delivery, status: 'sent', sent_at_utc: iso(finishedAt) });
      if (settings.repeat && index === 1) next = Math.min(next, finishedAt + REPEAT_DELAY_MS);
    } else {
      const code = telegramErrorCode(error);
      if (code === '429' && delivery.attempts < MAX_DELIVERY_ATTEMPTS) {
        const retryAt = finishedAt + Math.max(error.retryAfter, 60) * 1000;
        store.put('ReminderDeliveries', { ...delivery, status: 'retry', scheduled_at_utc: iso(retryAt),
          last_error_code: code });
        next = Math.min(next, retryAt);
      } else {
        const permanent = /^\d{3}$/.test(code) && Number(code) < 500;
        store.put('ReminderDeliveries', { ...delivery, status: permanent ? 'failed' : 'uncertain',
          last_error_code: code });
      }
      dependencies.log('reminder_' + code);
    }
  }
  return Number.isFinite(next) ? next : null;
}
