class TelegramError extends Error {
  constructor(code, retryAfter = 0) {
    super('telegram_' + code);
    this.code = code;
    this.retryAfter = retryAfter;
  }
}

function telegramApi(token, fetch, makeCsvBlob) {
  function request(method, data, multipart = false) {
    let response;
    try {
      response = fetch('https://api.telegram.org/bot' + token + '/' + method, {
        method: 'post',
        muteHttpExceptions: true,
        followRedirects: false,
        ...(multipart ? { payload: data } : { contentType: 'application/json', payload: JSON.stringify(data) })
      });
    } catch {
      // Apps Script exceptions can include a URL containing the token.
      throw new TelegramError('transport');
    }
    const status = response.getResponseCode();
    let result;
    try { result = JSON.parse(response.getContentText()); } catch { /* no verified response */ }
    if (status === 200 && result && result.ok === true) return result.result;
    if (result && result.ok === false && Number.isInteger(result.error_code) &&
        result.error_code >= 400 && result.error_code <= 599) {
      const after = result.parameters && result.parameters.retry_after;
      throw new TelegramError(result.error_code, Number.isSafeInteger(after) && after > 0 ? after : 0);
    }
    throw new TelegramError('unverified');
  }

  return {
    getUpdates(offset, limit) {
      return request('getUpdates', { offset, limit, timeout: 0, allowed_updates: ['message'] });
    },
    getMe() { return request('getMe', {}); },
    getWebhookInfo() { return request('getWebhookInfo', {}); },
    setCommands() {
      const descriptions = {
        start: 'Начать работу', status: 'Главная', feed: 'Записать кормление', history: 'История',
        stats: 'Статистика', settings: 'Настройки', csv: 'Скачать журнал', help: 'Помощь',
        cancel: 'Отменить ввод'
      };
      return request('setMyCommands', { commands: Object.entries(descriptions)
        .map(([command, description]) => ({ command, description })) });
    },
    send(message) {
      if (message.type === 'csv') {
        return request('sendDocument', { chat_id: message.chatId, document: makeCsvBlob(message.content) }, true);
      }
      return request('sendMessage', {
        chat_id: message.chatId, text: message.text,
        ...(message.keyboard ? { reply_markup: message.keyboard } : {})
      });
    }
  };
}

function telegramErrorCode(error) {
  const code = error instanceof TelegramError ? error.code : 'internal';
  return String(code);
}

function checkPollingBot(api, expected) {
  const bot = api.getMe();
  if (!bot || !bot.is_bot || !bot.username || (expected && bot.username.toLowerCase() !== expected.toLowerCase())) {
    throw new Error('unexpected_bot');
  }
  const webhook = api.getWebhookInfo();
  if (!webhook || typeof webhook.url !== 'string' || webhook.url !== '') throw new Error('active_webhook');
  return bot.username;
}
