import { DatabaseSync, backup } from 'node:sqlite'
import {
  constants,
  copyFileSync,
  mkdirSync,
  readdirSync,
  renameSync,
  unlinkSync,
  existsSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { check } from './domain.js'

function verify(file: string, ids: string[]) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    check(
      db.prepare('PRAGMA integrity_check').get()?.integrity_check === 'ok',
      'Ошибка целостности копии.',
    )
    check(
      db.prepare("SELECT value FROM state WHERE key='ids'").get()?.value === JSON.stringify(ids),
      'Проверьте пользователей копии.',
    )
  } finally {
    db.close()
  }
}
export async function makeBackup(file: string, ids: string[], kind = 'manual') {
  const folder = join(dirname(file), 'backups')
  mkdirSync(folder, { recursive: true, mode: 0o700 })
  const name =
    kind + '-' + new Date().toISOString().replaceAll(':', '-') + '-' + randomUUID() + '.sqlite'
  const destination = join(folder, name)
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    await backup(db, destination + '.tmp')
    verify(destination + '.tmp', ids)
    renameSync(destination + '.tmp', destination)
  } finally {
    db.close()
  }
  const copies = readdirSync(folder)
    .filter((n) => n.startsWith(kind + '-') && n.endsWith('.sqlite'))
    .sort()
    .reverse()
  for (const old of copies.slice(7)) unlinkSync(join(folder, old))
  return destination
}
export function restore(file: string, ids: string[], source: string) {
  check(
    ![file, file + '-wal', file + '-shm'].some((name) => existsSync(name)),
    'Для восстановления нужна пустая БД в отдельном томе.',
  )
  verify(source, ids)
  copyFileSync(source, file, constants.COPYFILE_EXCL)
  verify(file, ids)
}
