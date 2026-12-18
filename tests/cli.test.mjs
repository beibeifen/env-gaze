import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const cliPath = path.resolve('dist/cli.js');

test('CLI runs on fixture, returns non-zero with --strict, exports redacted HTML, and writes Zod/.env.example', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'env-gaze-cli-test-'));

  try {
    // Write a mini workspace with a live secret in .env and a client leak
    await fs.mkdir(path.join(tmpDir, 'src'), { recursive: true });
    const rawLiveSecret = 'sk-proj-UltraSecretNeverLeakMe9988776655';
    await fs.writeFile(
      path.join(tmpDir, '.env'),
      `OPENAI_API_KEY=${rawLiveSecret}\n`,
      'utf8'
    );
    await fs.writeFile(path.join(tmpDir, '.gitignore'), '.env\n', 'utf8');
    await fs.writeFile(
      path.join(tmpDir, 'src', 'LeakyWidget.tsx'),
      `'use client';\nexport const k = process.env.OPENAI_API_KEY;\n`,
      'utf8'
    );

    // 1. Run JSON format
    const { stdout: jsonOut } = await execFileAsync(process.execPath, [
      cliPath,
      tmpDir,
      '--json',
    ]);
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.leaks.length, 1);
    assert.equal(parsed.leaks[0].envName, 'OPENAI_API_KEY');
    // Verify raw live secret never appears in JSON report either!
    assert.ok(!jsonOut.includes(rawLiveSecret));

    // 2. Run --strict -> must exit with code 1
    let strictExitCode = 0;
    try {
      await execFileAsync(process.execPath, [cliPath, tmpDir, '--strict', '--no-color']);
    } catch (err) {
      strictExitCode = err.code;
    }
    assert.equal(strictExitCode, 1);

    // 3. Export standalone HTML & auto-generate .env.example + Zod schema
    const htmlDest = path.join(tmpDir, 'gaze-report.html');
    await execFileAsync(process.execPath, [
      cliPath,
      tmpDir,
      '--export',
      htmlDest,
      '--write-example',
      '.env.example',
      '--write-zod',
      'src/env.ts',
      '--no-color',
    ]);

    const exportedHtml = await fs.readFile(htmlDest, 'utf8');
    assert.ok(exportedHtml.includes('__ENV_GAZE_BOOTSTRAP__'));
    assert.ok(
      exportedHtml.includes('data:image/jpeg;base64,'),
      'Standalone HTML export must inline Nano Banana artworks as base64 data URIs!'
    );
    // CRITICAL SECURITY ASSERTION: Raw live secret must NEVER appear inside exported HTML!
    assert.ok(
      !exportedHtml.includes(rawLiveSecret),
      'Exported HTML must redact live .env secret values!'
    );

    const generatedExample = await fs.readFile(
      path.join(tmpDir, '.env.example'),
      'utf8'
    );
    assert.ok(generatedExample.includes('OPENAI_API_KEY='));
    assert.ok(!generatedExample.includes(rawLiveSecret));

    const generatedZod = await fs.readFile(
      path.join(tmpDir, 'src', 'env.ts'),
      'utf8'
    );
    assert.ok(generatedZod.includes('OPENAI_API_KEY'));
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('Interactive --ui server serves redacted HTML dashboard and live /api/rescan endpoint', async () => {
  const child = spawn(
    process.execPath,
    [cliPath, 'fixtures/nextjs-ai-saas', '--ui', '--no-open', '--port', '4591', '--no-color'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  try {
    const serverUrl = await new Promise((resolve, reject) => {
      let buf = '';
      const timeout = setTimeout(() => reject(new Error('UI server startup timeout')), 6000);
      child.stdout.on('data', (chunk) => {
        buf += chunk.toString('utf8');
        const m = buf.match(/http:\/\/127\.0\.0\.1:\d+/);
        if (m) {
          clearTimeout(timeout);
          resolve(m[0]);
        }
      });
      child.once('error', (err) => {
        clearTimeout(timeout);
        reject(err);
      });
    });

    const homeRes = await fetch(`${serverUrl}/`);
    assert.equal(homeRes.status, 200);
    const homeHtml = await homeRes.text();
    assert.ok(homeHtml.includes('__ENV_GAZE_BOOTSTRAP__'));
    assert.ok(homeHtml.includes('env-gaze'));

    const rescanRes = await fetch(`${serverUrl}/api/rescan`);
    assert.equal(rescanRes.status, 200);
    const rescanJson = await rescanRes.json();
    assert.equal(rescanJson.mode, 'cli-live');
    assert.ok(rescanJson.initialReport.leaks.length >= 3);

    const mascotRes = await fetch(`${serverUrl}/assets/eldritch-astrolabe.jpg`);
    assert.equal(mascotRes.status, 200);
    assert.equal(mascotRes.headers.get('content-type'), 'image/jpeg');
  } finally {
    child.kill('SIGTERM');
  }
});
