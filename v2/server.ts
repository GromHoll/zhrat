import { makeApp } from './api.js'
import { config } from './auth.js'
import { Store } from './store.js'
import { day, minute, local, shift } from './domain.js'
import type { Profile } from './nutrition.js'
import { makeBackup } from './backup.js'

const c = config(process.argv.includes('--demo'))
const store = new Store(c.file, c.ids)
if (c.demo) {
  const now = Date.now()
  const today = local(now, store.family().zone).slice(0, 10)
  store.put('profile', {
    version: 1,
    birth: shift(today, -95),
    birthWeight: 3250,
    rules: [{ date: shift(today, -70), diet: 'formula', mode: 'auto', eligible: true, manual: null }],
    weights: [
      [72, 3740],
      [52, 4100],
      [34, 4490],
      [26, 4620],
      [18, 4780],
      [12, 4870],
      [6, 4990],
      [1, 5040],
    ].map(([ago, grams]) => ({ date: shift(today, -ago), grams })),
  } satisfies Profile)
  for (let i = 0; i < 2; i++)
    store.put(c.ids[i], {
      ...store.user(c.ids[i]),
      registered: true,
      name: i ? 'Папа' : 'Мама',
      account: i ? 'Иван @demo_ivan' : 'Анна @demo_anna',
    })
  store.put('family', { ...store.family(), parents: { mom: c.ids[0], dad: c.ids[1] } })
  const amounts = [120, 90, 120, 150, 90, 120, 180, 120, 90, 120, 150]
  for (let i = 239; i >= 0; i--) {
    store.mutate(
      c.ids[i % 2],
      'sample' + i,
      'add',
      { ml: amounts[i % amounts.length] },
      now - (132 + i * 179) * minute,
    )
  }
}
const app = await makeApp(c, store)
if (!c.demo) {
  const daily = async () => {
    const last = store.read<number>('lastBackup') ?? 0
    if (Date.now() - last < day) return
    try {
      await makeBackup(c.file, c.ids, 'daily')
      store.put('lastBackup', Date.now())
    } catch {
      console.error('Daily backup failed')
    }
  }
  void daily()
  setInterval(daily, 60 * minute).unref()
}
const address = await app.listen({
  host: c.demo ? '127.0.0.1' : '0.0.0.0',
  port: c.demo ? Number(process.env.DEMO_PORT ?? 4173) : 3000,
})
console.log(c.demo ? 'Демо: ' + address : 'Сервер готов')
async function shutdown() {
  await app.close()
  process.exitCode = 0
}
process.once('SIGINT', shutdown)
process.once('SIGTERM', shutdown)
