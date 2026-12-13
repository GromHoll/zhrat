const UPDATE_BATCH_SIZE = 20;
const TICK_WORK_BUDGET_MS = 25000;
const OFFSET_RESET_MS = 6 * 86400000;
const PROCESSED_RETENTION_MS = 2 * 86400000;

function advanceOffset(properties, updateId, now) {
  properties.setProperties({ lastUpdateOffset: String(updateId + 1), lastUpdateAt: String(now) });
}

function processed(store, id) {
  return store.list('ProcessedUpdates').some(row => row.update_id === id);
}

function commitUpdate(store, properties, pending) {
  if (!processed(store, pending.id)) {
    // A missing hint forces the next eligible tick to recompute the schedule.
    properties.deleteProperty('nextReminderCheck');
    applyPlan(store, properties, pending);
    store.put('ProcessedUpdates', { update_id: pending.id, processed_at_utc: iso(pending.at), status: 'applied' });
  }
}

function handleIncoming(store, properties, dependencies, update) {
  const { message, update_id: id } = update;
  const userId = privateIdentity(message);
  const now = dependencies.now();
  if (!dependencies.allowed.has(userId) || typeof message.text !== 'string' ||
      !Number.isSafeInteger(message.date) || message.date < 1 || message.date * 1000 > now + 60000) {
    advanceOffset(properties, id, now);
    return;
  }
  if (processed(store, id)) {
    advanceOffset(properties, id, now);
    return;
  }
  const stage = stageUpdate(store, properties);
  const replies = handleMessage(stage, update, userId, dependencies);
  const pending = { id, at: now, ...stage.plan() };
  properties.setProperty('pendingUpdate', JSON.stringify(pending));
  commitUpdate(store, properties, pending);
  advanceOffset(properties, id, now);
  properties.deleteProperty('pendingUpdate');

  // Replies and partner messages are best-effort; replay never sends them twice.
  for (const reply of replies) {
    try { dependencies.api.send(reply); } catch (error) {
      dependencies.log('reply_' + telegramErrorCode(error));
    }
  }
}

function pollingTick(store, properties, dependencies) {
  const started = dependencies.now();
  const rawPending = properties.getProperty('pendingUpdate');
  if (rawPending) {
    const pending = JSON.parse(rawPending);
    commitUpdate(store, properties, pending);
    advanceOffset(properties, pending.id, started);
    properties.deleteProperty('pendingUpdate');
  }
  const last = Number(properties.getProperty('lastUpdateAt'));
  let offset = Number(properties.getProperty('lastUpdateOffset'));
  // Telegram may choose a new update ID sequence after at least a week of inactivity.
  // At six days our acknowledged updates have already expired from its queue.
  if (offset && last && started - last >= OFFSET_RESET_MS) {
    offset = 0;
    properties.deleteProperty('lastUpdateOffset');
  }

  if (Number(properties.getProperty('pollRetryAt')) > started) return 'backoff';
  let batch;
  try {
    batch = dependencies.api.getUpdates(offset, UPDATE_BATCH_SIZE + 1);
  } catch (error) {
    if (!(error instanceof TelegramError) || error.code !== 429) throw error;
    properties.setProperty('pollRetryAt', String(dependencies.now() + Math.max(60, error.retryAfter) * 1000));
    dependencies.log('poll_429');
    return 'backoff';
  }
  if (!Array.isArray(batch)) throw new Error('invalid_updates_response');
  const valid = batch.filter(update => update && Number.isSafeInteger(update.update_id) && update.update_id > 0);
  if (batch.length !== valid.length) dependencies.log('invalid_update_id');
  const updates = valid.sort((a, b) => a.update_id - b.update_id);
  let handled = 0;
  for (const update of updates) {
    if (update.update_id < offset) continue;
    if (handled >= UPDATE_BATCH_SIZE || dependencies.now() - started >= TICK_WORK_BUDGET_MS) return 'backlog';
    handleIncoming(store, properties, dependencies, update);
    offset = update.update_id + 1;
    handled++;
  }
  if (batch.length >= UPDATE_BATCH_SIZE + 1) return 'backlog';

  const hint = properties.getProperty('nextReminderCheck');
  if (hint === null || (hint !== 'idle' && Number(hint) <= dependencies.now())) {
    const next = checkReminders(store, dependencies);
    properties.setProperty('nextReminderCheck', next === null ? 'idle' : String(next));
  }

  // The pending plan is cleared, and data older than 48h cannot still be in
  // Telegram's 24h queue. This also prunes IDs from before an offset reset.
  const nextPrune = Number(properties.getProperty('nextProcessedPrune'));
  if (started >= nextPrune) {
    const more = store.pruneProcessed(started - PROCESSED_RETENTION_MS, 200);
    properties.setProperty('nextProcessedPrune', String(started + (more ? 60000 : DAY_MS)));
  }
  return 'ok';
}
