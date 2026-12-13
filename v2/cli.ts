import { config } from './auth.js'
import { setup, inspectBot, TelegramError } from './telegram.js'
import { Store } from './store.js'
import { makeBackup, restore } from './backup.js'
import { importSheets } from './import.js'
import { check, Problem } from './domain.js'

async function run() {
  const c = config()
  const [action, arg, ...flags] = process.argv.slice(2)
  switch (action) {
    case 'check-bot':
      console.log(await inspectBot(c))
      break
    case 'setup-bot':
      await setup(c)
      console.log('Меню и webhook настроены.')
      break
    case 'backup':
      console.log(process.env.ZHRAT_REVISION ?? 'local', await makeBackup(c.file, c.ids))
      break
    case 'restore':
      check(arg, 'Укажите путь к резервной копии.')
      restore(c.file, c.ids, arg)
      console.log('Копия восстановлена и проверена.')
      break
    case 'import': {
      check(
        arg && flags.every((f) => ['--apply', '--same-bot'].includes(f)),
        'Укажите каталог CSV и проверьте параметры.',
      )
      const apply = flags.includes('--apply')
      const store = new Store(apply ? c.file : ':memory:', c.ids)
      try {
        console.log(JSON.stringify({ apply, ...importSheets(store, arg, flags.includes('--same-bot')) }))
      } finally {
        store.db.close()
      }
      break
    }
    default:
      throw new Problem('Команды: check-bot, setup-bot, backup, restore, import.')
  }
}
run().catch((error) => {
  console.error(
    error instanceof Problem || error instanceof TelegramError
      ? error.message
      : 'Операция не выполнена. Проверьте настройки, файлы и соединение.',
  )
  process.exitCode = 1
})
