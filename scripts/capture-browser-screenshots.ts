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
    const p1 = path.join(SCREENSHOTS_DIR, '01-landing-workspace.png');
    console.log(`Capturing 1: Desktop Landing -> ${p1}`);
    execSync(
      `"${EDGE_PATH}" --headless --disable-gpu --virtual-time-budget=2000 --window-size=1280,900 --screenshot="${p1}" "http://localhost:${PORT}/#workspace"`,
      { stdio: 'ignore' },
    );

    // Capture 2: Mobile Viewport
    const p2 = path.join(SCREENSHOTS_DIR, '02-mobile-viewport.png');
    console.log(`Capturing 2: Mobile Viewport -> ${p2}`);
    execSync(
      `"${EDGE_PATH}" --headless --disable-gpu --virtual-time-budget=2000 --window-size=390,844 --screenshot="${p2}" "http://localhost:${PORT}/#workspace"`,
      { stdio: 'ignore' },
    );

    // Capture 3: Investigation Report (JWST Demo)
    const p3 = path.join(SCREENSHOTS_DIR, '03-investigation-report.png');
    console.log(`Capturing 3: Investigation Report -> ${p3}`);
    execSync(
      `"${EDGE_PATH}" --headless --disable-gpu --virtual-time-budget=3000 --window-size=1280,1200 --screenshot="${p3}" "http://localhost:${PORT}/?demo=d0000001-0000-4000-8000-000000000001#workspace"`,
      { stdio: 'ignore' },
    );

    // Capture 4: Expanded Citation (Titanic Regulatory Omission)
    const p4 = path.join(SCREENSHOTS_DIR, '04-expanded-citation.png');
    console.log(`Capturing 4: Expanded Citation -> ${p4}`);
    execSync(
      `"${EDGE_PATH}" --headless --disable-gpu --virtual-time-budget=3000 --window-size=1280,1100 --screenshot="${p4}" "http://localhost:${PORT}/?demo=d0000002-0000-4000-8000-000000000002#workspace"`,
      { stdio: 'ignore' },
    );

    // Capture 5: Demonstration Provenance Banner
    const p5 = path.join(SCREENSHOTS_DIR, '05-demo-provenance-banner.png');
    console.log(`Capturing 5: Demo Provenance Banner -> ${p5}`);
    execSync(
      `"${EDGE_PATH}" --headless --disable-gpu --virtual-time-budget=3000 --window-size=1280,800 --screenshot="${p5}" "http://localhost:${PORT}/?demo=d0000001-0000-4000-8000-000000000001#workspace"`,
      { stdio: 'ignore' },
    );

    console.log('✓ All 5 screenshots captured successfully:');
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
