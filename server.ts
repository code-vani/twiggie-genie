import fs from 'node:fs';
import path from 'node:path';
import middie from '@fastify/middie';
import fastifyStatic from '@fastify/static';
import { buildApp } from './backend/app.ts';
import { loadDatabaseEnv } from './database/index.ts';

function resolvePort(): number {
  const flagIndex = process.argv.indexOf('--port');
  if (flagIndex !== -1 && process.argv[flagIndex + 1]) {
    const parsed = Number(process.argv[flagIndex + 1]);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  const envPort = Number(process.env.PORT ?? 3000);
  return Number.isFinite(envPort) && envPort > 0 ? envPort : 3000;
}

function resolveHost(): string {
  const flagIndex = process.argv.indexOf('--host');
  if (flagIndex !== -1 && process.argv[flagIndex + 1]) {
    return process.argv[flagIndex + 1];
  }
  return process.env.HOST ?? '0.0.0.0';
}

export async function createIntegratedServer() {
  loadDatabaseEnv();
  const app = buildApp();
  const isProduction = process.env.NODE_ENV === 'production';

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });

    await app.register(middie);
    app.use((req, res, next) => {
      const requestPath = (req.url ?? '/').split('?')[0];
      if (
        requestPath === '/health' ||
        requestPath.startsWith('/health/') ||
        requestPath === '/api' ||
        requestPath.startsWith('/api/') ||
        requestPath === '/mcp' ||
        requestPath.startsWith('/mcp/')
      ) {
        next();
        return;
      }
      vite.middlewares(req, res, next);
    });

    app.addHook('onClose', async () => {
      await vite.close();
    });
  } else {
    const distDir = path.resolve(import.meta.dirname, 'dist');
    if (fs.existsSync(distDir)) {
      await app.register(fastifyStatic, {
        root: distDir,
        prefix: '/',
        wildcard: false,
      });

      app.setNotFoundHandler((request, reply) => {
        const requestPath = request.url.split('?')[0];
        if (
          requestPath === '/health' ||
          requestPath.startsWith('/health/') ||
          requestPath === '/api' ||
          requestPath.startsWith('/api/') ||
          requestPath === '/mcp' ||
          requestPath.startsWith('/mcp/')
        ) {
          return reply.code(404).send({ error: 'Not found' });
        }
        return reply.sendFile('index.html');
      });
    }
  }

  return app;
}

async function start(): Promise<void> {
  const app = await createIntegratedServer();
  const port = resolvePort();
  const host = resolveHost();

  try {
    await app.listen({ port, host });
  } catch (error) {
    app.log.error(error);
    process.exit(1);
  }
}

const entryArg = process.argv[1];
if (entryArg && import.meta.url.endsWith(path.basename(entryArg))) {
  void start();
}
