import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as esbuild from 'esbuild';

const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function buildAll() {
  const distDir = path.join(rootDir, 'dist');
  const docsDir = path.join(rootDir, 'docs');
  await fs.rm(distDir, { recursive: true, force: true });
  await fs.mkdir(distDir, { recursive: true });
  await fs.mkdir(docsDir, { recursive: true });

  // 1. Emit TypeScript declarations (.d.ts) for library consumers
  const tscBin = path.join(
    rootDir,
    'node_modules',
    'typescript',
    'bin',
    'tsc'
  );
  await execFileAsync(process.execPath, [
    tscBin,
    '--emitDeclarationOnly',
    '--declaration',
    '--declarationDir',
    distDir,
  ]);

  // 2. Bundle isomorphic library entrypoint (dist/index.js)
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'index.ts')],
    outfile: path.join(distDir, 'index.js'),
    bundle: true,
    format: 'esm',
    platform: 'neutral',
    target: 'es2022',
    sourcemap: false,
  });

  // 3. Bundle zero-dependency CLI binary (dist/cli.js) with Node shebang
  await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'cli', 'index.ts')],
    outfile: path.join(distDir, 'cli.js'),
    bundle: true,
    format: 'esm',
    platform: 'node',
    target: 'node18',
    banner: {
      js: '#!/usr/bin/env node',
    },
  });

  // 4. Bundle Browser Interactive Playground & Single-File UI Template
  const webBundle = await esbuild.build({
    entryPoints: [path.join(rootDir, 'src', 'web', 'app.ts')],
    bundle: true,
    format: 'esm',
    platform: 'browser',
    target: 'es2022',
    minify: true,
    write: false,
  });

  const webJs = webBundle.outputFiles[0].text;
  const webCss = await fs.readFile(
    path.join(rootDir, 'src', 'web', 'styles.css'),
    'utf8'
  );
  const htmlTemplate = await fs.readFile(
    path.join(rootDir, 'src', 'web', 'template.html'),
    'utf8'
  );

  const finalHtml = htmlTemplate
    .replace('/*__INLINE_CSS__*/', () => webCss)
    .replace('/*__INLINE_JS__*/', () => webJs);

  // Write to dist/ui-template.html (for `npx env-gaze --ui` & `--export`)
  await fs.writeFile(path.join(distDir, 'ui-template.html'), finalHtml, 'utf8');

  // Write to docs/index.html + docs/.nojekyll (for zero-config GitHub Pages deployment!)
  await fs.writeFile(path.join(docsDir, 'index.html'), finalHtml, 'utf8');
  await fs.writeFile(path.join(docsDir, '.nojekyll'), '', 'utf8');

  // Copy optimized bioluminescent Nano Banana assets to dist/assets for npm package `--ui` & `--export`
  const docsAssetsDir = path.join(docsDir, 'assets');
  const distAssetsDir = path.join(distDir, 'assets');
  try {
    const assetEntries = await fs.readdir(docsAssetsDir);
    await fs.mkdir(distAssetsDir, { recursive: true });
    for (const file of assetEntries) {
      await fs.copyFile(
        path.join(docsAssetsDir, file),
        path.join(distAssetsDir, file)
      );
    }
  } catch {
    // skip if no docs/assets
  }

  // 5. Materialize `fixtures/nextjs-ai-saas` sample repo on disk for instant CLI demoing
  const { DEMO_PRESETS } = await import(
    new URL('../dist/index.js', import.meta.url).href
  );
  const demoFixtureDir = path.join(rootDir, 'fixtures', 'nextjs-ai-saas');
  for (const file of DEMO_PRESETS[0].files) {
    // Do not write a real-looking `.env` file with fake secrets to git-tracked fixtures without safe `.env.sample-local` or safe prefix;
    // Note: DEMO_PRESETS[0] uses clearly labeled fake demo tokens, let's keep `.env.example` + `.env` (or sanitize `.env` so GitHub Push Protection never blocks `git push`!)
    const safeContent = file.content
      .replace(/sk_live_[A-Za-z0-9]+/g, 'sk_test_example_demo_only_not_real_0000')
      .replace(/sk-proj-[A-Za-z0-9]+/g, 'sk-proj-demo_placeholder_key_for_gaze_test_0000')
      .replace(/sk-ant-[A-Za-z0-9-]+/g, 'sk-ant-demo_placeholder_key_for_gaze_test_0000')
      .replace(/whsec_[A-Za-z0-9]+/g, 'whsec_demo_placeholder_webhook_secret_0000');

    // Skip writing `.env` directly since root `.gitignore` ignores `.env`
    if (file.path === '.env') continue;
    const targetPath = path.join(demoFixtureDir, file.path);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, safeContent, 'utf8');
  }

  const cliSizeKb = (
    (await fs.stat(path.join(distDir, 'cli.js'))).size / 1024
  ).toFixed(1);
  const uiSizeKb = (
    (await fs.stat(path.join(docsDir, 'index.html'))).size / 1024
  ).toFixed(1);

  console.log(
    `✔ Built env-gaze successfully! CLI: ${cliSizeKb} KB | Standalone Web Studio (docs/index.html): ${uiSizeKb} KB`
  );
}

buildAll().catch((err) => {
  console.error(err);
  process.exit(1);
});
