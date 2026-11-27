import { spawn, execSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as path from 'node:path';

const PORT = 3005;
const SCREENSHOTS_DIR = path.resolve(process.cwd(), 'docs/screenshots');
const EDGE_PATH = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';

async function waitForServer(url: string, timeoutMs = 25000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // wait and retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return false;
}

async function main() {
  if (!fs.existsSync(SCREENSHOTS_DIR)) {
    fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  }

  if (!fs.existsSync(EDGE_PATH)) {
    console.error(`Edge executable not found at ${EDGE_PATH}`);
    process.exit(1);
  }

  console.log(`Starting Next.js server on port ${PORT}...`);
  // Start production next server
  const server = spawn('npx.cmd', ['next', 'start', '-p', String(PORT)], {
    cwd: path.resolve(process.cwd(), 'apps/web'),
    stdio: 'pipe',
    shell: true,
  });

  server.stdout?.on('data', (d) => process.stdout.write(`[server] ${d}`));
  server.stderr?.on('data', (d) => process.stderr.write(`[server-err] ${d}`));

  try {
    const isReady = await waitForServer(`http://localhost:${PORT}/api/health`);
    if (!isReady) {
      throw new Error(`Server failed to start on port ${PORT} within timeout.`);
    }
    console.log(`✓ Server is ready at http://localhost:${PORT}`);

    // Capture 1: Desktop Landing Workspace
    const desktopPath = path.join(SCREENSHOTS_DIR, '01-landing-workspace.png');
    console.log(`Capturing desktop screenshot -> ${desktopPath}`);
    execSync(
      `"${EDGE_PATH}" --headless --disable-gpu --window-size=1280,900 --screenshot="${desktopPath}" "http://localhost:${PORT}/#workspace"`,
      { stdio: 'ignore' },
    );

    // Capture 2: Mobile Viewport
    const mobilePath = path.join(SCREENSHOTS_DIR, '02-mobile-viewport.png');
    console.log(`Capturing mobile screenshot -> ${mobilePath}`);
    execSync(
      `"${EDGE_PATH}" --headless --disable-gpu --window-size=390,844 --screenshot="${mobilePath}" "http://localhost:${PORT}/#workspace"`,
      { stdio: 'ignore' },
    );

    console.log('✓ Screenshots captured successfully:');
    for (const file of fs.readdirSync(SCREENSHOTS_DIR)) {
      const stats = fs.statSync(path.join(SCREENSHOTS_DIR, file));
      console.log(`  - ${file} (${(stats.size / 1024).toFixed(1)} KB)`);
    }
  } finally {
    console.log('Shutting down server...');
    try {
      execSync(`taskkill /F /T /PID ${server.pid}`, { stdio: 'ignore' });
    } catch {
      // already exited
    }
    server.kill();
    process.exit(0);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
