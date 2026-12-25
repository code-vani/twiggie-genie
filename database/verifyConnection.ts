import { checkDatabaseConnection, closeDatabasePool } from './connection.ts';

async function main(): Promise<void> {
  try {
    const status = await checkDatabaseConnection();
    console.log(JSON.stringify(status, null, 2));
    if (!status.connected || !status.selectOneOk) {
      process.exitCode = 1;
    }
  } finally {
    await closeDatabasePool();
  }
}

void main();
