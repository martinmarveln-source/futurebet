import 'dotenv/config';
import sql from './src/app/api/utils/sql.ts';
import cron from 'node-cron';
import { syncSandboxFromDatabase } from './src/lib/sandboxSync.ts';

async function sync() {
  console.log('Starting automated Sandbox DB sync from matches_cache...');
  try {
    const { inserted, skipped, scanned } = await syncSandboxFromDatabase(sql, { limit: 2500 });
    console.log(`DB sync complete! Scanned: ${scanned}, Upserted: ${inserted}, Skipped: ${skipped}`);
  } catch (error: any) {
    console.error('Error during DB sandbox sync:', error);
  }
}

sync();

cron.schedule('0 9,14,18,23 * * *', () => {
  console.log('Running scheduled DB sandbox sync task...');
  sync();
});

console.log('Background worker running. Scheduled to sync from matches_cache at 09:00, 14:00, 18:00, and 23:00.');
