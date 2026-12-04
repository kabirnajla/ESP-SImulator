import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const apiDir = path.join(projectRoot, 'app', 'api');
const backupDir = path.join(projectRoot, '.api-backup');
const nextTypesDir = path.join(projectRoot, '.next', 'types');

let movedApi = false;

function restoreApiDir() {
  if (!movedApi) return;
  if (fs.existsSync(backupDir) && !fs.existsSync(apiDir)) {
    fs.renameSync(backupDir, apiDir);
    movedApi = false;
    console.log('[build:static] Restored app/api from .api-backup');
  }
}

// Guard against Ctrl+C / SIGTERM so app/api is never left displaced
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try {
      restoreApiDir();
    } finally {
      process.exit(1);
    }
  });
}

let exitCode = 0;

try {
  if (fs.existsSync(backupDir)) {
    if (!fs.existsSync(apiDir)) {
      console.warn('[build:static] Found leftover .api-backup without app/api; proceeding with existing backup.');
      movedApi = true;
    } else {
      throw new Error(
        'Both app/api and .api-backup exist. Please resolve .api-backup manually before running build:static.',
      );
    }
  } else if (fs.existsSync(apiDir)) {
    fs.renameSync(apiDir, backupDir);
    movedApi = true;
    console.log('[build:static] Temporarily moved app/api -> .api-backup');
  }

  // Clear stale generated route types so TypeScript does not reference the moved app/api routes
  if (fs.existsSync(nextTypesDir)) {
    fs.rmSync(nextTypesDir, { recursive: true, force: true });
  }

  const nextBin = path.join(projectRoot, 'node_modules', 'next', 'dist', 'bin', 'next');
  const command = fs.existsSync(nextBin) ? process.execPath : 'npx';
  const args = fs.existsSync(nextBin) ? [nextBin, 'build'] : ['next', 'build'];

  console.log('[build:static] Running next build with STATIC_EXPORT=true NEXT_PUBLIC_STATIC_EXPORT=true...');
  const result = spawnSync(command, args, {
    cwd: projectRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      NODE_ENV: 'production',
      STATIC_EXPORT: 'true',
      NEXT_PUBLIC_STATIC_EXPORT: 'true',
    },
  });

  if (result.error) {
    throw result.error;
  }
  exitCode = typeof result.status === 'number' ? result.status : 1;
} finally {
  restoreApiDir();
}

process.exitCode = exitCode;
