import Database from 'better-sqlite3';
import { resolve } from 'node:path';

const source = process.env.DATABASE_PATH || './data/matches.sqlite';
const destination = process.argv[2];
if (!destination || resolve(source) === resolve(destination)) {
  console.error('Usage: npm run backup -- PATH_TO_NEW_BACKUP.sqlite (must differ from DATABASE_PATH)');
  process.exitCode = 1;
} else {
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destination);
    console.log('Consistent SQLite backup completed. Protect the backup as private session data.');
  } finally { db.close(); }
}
