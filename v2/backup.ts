import { DatabaseSync, backup } from 'node:sqlite'
import {
  constants,
  chmodSync,
  copyFileSync,
  linkSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  existsSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { check } from './domain.js'

// Only run this on a private staging file. A portable snapshot must not depend
// on WAL or shared memory files, including on a read-only recovery mount.
function prepareSnapshot(file: string, ids: string[]) {
  chmodSync(file, 0o600)
  const db = new DatabaseSync(file)
  try {
    check(db.prepare('PRAGMA journal_mode=DELETE').get()?.journal_mode === 'delete')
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
function clearStagingFile(file: string) {
  for (const suffix of ['', '-wal', '-shm', '-journal']) rmSync(file + suffix, { force: true })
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
    prepareSnapshot(destination + '.tmp', ids)
    renameSync(destination + '.tmp', destination)
  } finally {
    db.close()
    clearStagingFile(destination + '.tmp')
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
  check(
    !statSync(source + '-wal', { throwIfNoEntry: false })?.size,
    'Выберите завершённую резервную копию.',
  )
  const staging = file + '.' + randomUUID() + '.tmp'
  try {
    copyFileSync(source, staging, constants.COPYFILE_EXCL)
    prepareSnapshot(staging, ids)
    // Publish atomically without overwriting a database created in the meantime.
    linkSync(staging, file)
  } finally {
    clearStagingFile(staging)
  }
}
