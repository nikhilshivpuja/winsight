import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const electronExe = require('electron');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.resolve(__dirname, '..');

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const attached = process.argv.includes('--attach');

if (process.argv.includes('--dry-run')) {
  console.log(
    JSON.stringify({
      electronExe,
      appDir,
      hasRunAsNode: 'ELECTRON_RUN_AS_NODE' in env,
      detached: !attached,
    }),
  );
  process.exit(0);
}

if (attached) {
  const child = spawn(electronExe, [appDir], {
    stdio: 'inherit',
    env,
  });
  child.on('exit', (code) => {
    process.exit(code ?? 0);
  });
} else {
  const child = spawn(electronExe, [appDir], {
    detached: true,
    stdio: 'ignore',
    env,
  });
  child.unref();
  console.log('WinSight launched independently.');
}
