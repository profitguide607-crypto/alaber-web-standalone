#!/usr/bin/env node
// Offline staging only. Never replaces a running AlABER database.
import 'reflect-metadata';
import { resolve } from 'node:path';
import { LocalBackupBundle } from '../dist/messaging/engine/providers/local-backup-bundle.js';
const args = process.argv.slice(2), id = args[args.indexOf('--id') + 1], to = args[args.indexOf('--to') + 1];
if (!args.includes('--id') || !args.includes('--to') || !id || !to || args.length !== 4) {
 console.error('Usage: node scripts/chat-backup-restore.mjs --id BACKUP_ID --to NEW_EMPTY_DIRECTORY');
 process.exitCode = 2;
} else {
 try {
  await new LocalBackupBundle().verifyBundle(id, resolve(to));
  console.info('Verified SQLite and private media staged. Live database was not changed.');
 } catch {
  console.error('Restore staging failed. Check backup ID, local secret, integrity, and an absent destination directory.');
  process.exitCode = 1;
 }
}
