import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');
const nextTypesDir = path.join(projectRoot, '.next', 'types');

// Server-only App Router directories that cannot be statically exported with `output: "export"`
const serverRouteDirs = [
  {
    label: 'app/api',
    srcDir: path.join(projectRoot, 'app', 'api'),
    backupDir: path.join(projectRoot, '.api-backup'),
    backupLabel: '.api-backup',
    moved: false,
  },
  {
    label: 'app/.well-known',
    srcDir: path.join(projectRoot, 'app', '.well-known'),
    backupDir: path.join(projectRoot, '.well-known-backup'),
    backupLabel: '.well-known-backup',
    moved: false,
  },
  {
    label: 'app/mcp',
    srcDir: path.join(projectRoot, 'app', 'mcp'),
    backupDir: path.join(projectRoot, '.mcp-backup'),
    backupLabel: '.mcp-backup',
    moved: false,
  },
];

function restoreServerRouteDirs() {
  for (const entry of [...serverRouteDirs].reverse()) {
    if (!entry.moved) continue;
    if (fs.existsSync(entry.backupDir) && !fs.existsSync(entry.srcDir)) {
      fs.renameSync(entry.backupDir, entry.srcDir);
      entry.moved = false;
      console.log(`[build:static] Restored ${entry.label} from ${entry.backupLabel}`);
    }
  }
}

// Guard against Ctrl+C / SIGTERM so server route dirs are never left displaced
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    try {
      restoreServerRouteDirs();
    } finally {
      process.exit(1);
    }
  });
}

let exitCode = 0;

try {
  for (const entry of serverRouteDirs) {
    if (fs.existsSync(entry.backupDir)) {
      if (!fs.existsSync(entry.srcDir)) {
        console.warn(
          `[build:static] Found leftover ${entry.backupLabel} without ${entry.label}; proceeding with existing backup.`,
        );
        entry.moved = true;
      } else {
        throw new Error(
          `Both ${entry.label} and ${entry.backupLabel} exist. Please resolve ${entry.backupLabel} manually before running build:static.`,
        );
      }
    } else if (fs.existsSync(entry.srcDir)) {
      fs.renameSync(entry.srcDir, entry.backupDir);
      entry.moved = true;
      console.log(`[build:static] Temporarily moved ${entry.label} -> ${entry.backupLabel}`);
    }
  }

  // Clear stale generated route types so TypeScript does not reference moved server routes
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
  restoreServerRouteDirs();
}

process.exitCode = exitCode;
