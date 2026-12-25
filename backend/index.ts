import { loadDatabaseEnv } from '../database/index.ts';
import { buildApp } from './app.ts';

async function start(): Promise<void> {
  loadDatabaseEnv();
  const app = buildApp();
  const port = Number(process.env.PORT ?? 4000);
  const host = process.env.HOST ?? '0.0.0.0';

  try {
    await app.listen({ port, host });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url.endsWith(entryArg)) {
  void start();
}
