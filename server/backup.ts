// npm run backup -- <target.db>   Online, consistent snapshot (works while the server runs).
// Schedule it (cron / k8s CronJob) and copy the file off-host, encrypted. Restore = stop server, replace DB_PATH file.

import 'dotenv/config';
import { existsSync } from 'node:fs';
import { SqliteCallRepository } from './adapters/sqliteCallRepository';

const target = process.argv[2];
if (!target) {
  console.error('usage: npm run backup -- <target.db>');
  process.exit(2);
}
if (existsSync(target)) {
  console.error(`refusing to overwrite ${target}`);
  process.exit(2);
}
const repo = await SqliteCallRepository.open(process.env.DB_PATH || './data/calls.db');
repo.backupTo(target);
await repo.close();
console.log(`backup written: ${target}`);
