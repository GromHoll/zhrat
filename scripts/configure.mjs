import { readFile, writeFile } from 'node:fs/promises';

const [scriptId, extra] = process.argv.slice(2);
if (extra || !/^[\w-]{25,}$/.test(scriptId ?? '')) {
  console.error('Укажите Script ID: npm run configure -- SCRIPT_ID');
  process.exitCode = 1;
} else {
  const path = new URL('../.clasp.json', import.meta.url);
  const configuration = { scriptId, rootDir: 'src' };
  try {
    await writeFile(path, JSON.stringify(configuration, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const existing = JSON.parse(await readFile(path, 'utf8'));
    if (existing.scriptId !== scriptId || existing.rootDir !== 'src') {
      console.error('Файл .clasp.json уже указывает на другой проект или каталог.');
      process.exitCode = 1;
    }
  }
}
