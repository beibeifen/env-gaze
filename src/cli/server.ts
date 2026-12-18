import { exec } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as http from 'node:http';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeWorkspace } from '../core/gaze-engine.js';
import type { VirtualFile, GazeReport } from '../core/types.js';
import {
  redactVirtualFilesForShareableUi,
  scanLocalDirectory,
} from './fs-scanner.js';

export interface EmbeddedWorkspacePayload {
  mode: 'cli-live' | 'static-export';
  projectName: string;
  files: VirtualFile[];
  initialReport: GazeReport;
}

const SAFE_ASSET_FILES = new Set([
  'eldritch-scene.jpg',
  'eldritch-astrolabe.jpg',
  'eldritch-flesh.jpg',
  'eldritch-eyeball.jpg',
]);

async function resolveAssetsDir(): Promise<string | null> {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(thisDir, 'assets'),
    path.join(thisDir, '..', 'docs', 'assets'),
  ];
  for (const dir of candidates) {
    try {
      const st = await fs.stat(dir);
      if (st.isDirectory()) return dir;
    } catch {
      // try next
    }
  }
  return null;
}

async function loadWebUiTemplate(): Promise<string> {
  const thisDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(thisDir, 'ui-template.html'),
    path.join(thisDir, '..', 'docs', 'index.html'),
  ];

  for (const candidate of candidates) {
    try {
      return await fs.readFile(candidate, 'utf8');
    } catch {
      // try next
    }
  }
  throw new Error(
    'Web UI template not found. Run `npm run build` first to compile the interactive dashboard.'
  );
}

async function inlineAssetsAsDataUris(html: string): Promise<string> {
  const assetsDir = await resolveAssetsDir();
  if (!assetsDir) return html;

  let out = html;
  for (const filename of SAFE_ASSET_FILES) {
    try {
      const buf = await fs.readFile(path.join(assetsDir, filename));
      const dataUri = `data:image/jpeg;base64,${buf.toString('base64')}`;
      out = out.split(`./assets/${filename}`).join(dataUri);
    } catch {
      // keep relative path if asset missing
    }
  }
  return out;
}

export async function buildStandaloneHtmlReport(
  files: VirtualFile[],
  report: GazeReport,
  mode: 'cli-live' | 'static-export' = 'static-export'
): Promise<string> {
  let template = await loadWebUiTemplate();
  if (mode === 'static-export') {
    template = await inlineAssetsAsDataUris(template);
  }
  const safeFiles = redactVirtualFilesForShareableUi(files);

  const payload: EmbeddedWorkspacePayload = {
    mode,
    projectName: report.projectName,
    files: safeFiles,
    initialReport: report,
  };

  const serialized = JSON.stringify(payload).replace(/<\//g, '<\\/');
  const injection = `<script>window.__ENV_GAZE_BOOTSTRAP__ = ${serialized};</script>`;

  if (template.includes('<!--__ENV_GAZE_BOOTSTRAP__-->')) {
    return template.replace('<!--__ENV_GAZE_BOOTSTRAP__-->', injection);
  }
  return template.replace('</head>', `${injection}\n</head>`);
}

function tryOpenBrowser(url: string): void {
  const platform = process.platform;
  const cmd =
    platform === 'win32'
      ? `start "" "${url}"`
      : platform === 'darwin'
        ? `open "${url}"`
        : `xdg-open "${url}"`;
  exec(cmd, () => {
    // Ignore errors in headless/CI environments
  });
}

export async function startInteractiveUiServer(options: {
  targetDir: string;
  port?: number;
  openBrowser?: boolean;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const resolvedDir = path.resolve(options.targetDir);
  const projectName = path.basename(resolvedDir);
  const assetsDir = await resolveAssetsDir();

  const buildFreshPayload = async (): Promise<EmbeddedWorkspacePayload> => {
    const rawFiles = await scanLocalDirectory(resolvedDir);
    const report = analyzeWorkspace(rawFiles, { projectName });
    return {
      mode: 'cli-live',
      projectName: report.projectName,
      files: redactVirtualFilesForShareableUi(rawFiles),
      initialReport: report,
    };
  };

  let latestFiles = await scanLocalDirectory(resolvedDir);
  let latestReport = analyzeWorkspace(latestFiles, { projectName });

  const server = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (reqUrl.pathname.startsWith('/assets/') && assetsDir) {
        const assetName = path.basename(reqUrl.pathname);
        if (SAFE_ASSET_FILES.has(assetName)) {
          try {
            const imgBuf = await fs.readFile(path.join(assetsDir, assetName));
            res.writeHead(200, {
              'Content-Type': 'image/jpeg',
              'Cache-Control': 'public, max-age=3600',
            });
            res.end(imgBuf);
            return;
          } catch {
            // fall through to 404
          }
        }
      }

      if (reqUrl.pathname === '/api/rescan') {
        const fresh = await buildFreshPayload();
        latestFiles = fresh.files;
        latestReport = fresh.initialReport;
        res.writeHead(200, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(JSON.stringify(fresh));
        return;
      }

      if (reqUrl.pathname === '/' || reqUrl.pathname === '/index.html') {
        const html = await buildStandaloneHtmlReport(
          latestFiles,
          latestReport,
          'cli-live'
        );
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        res.end(html);
        return;
      }

      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end(err instanceof Error ? err.message : 'Internal Server Error');
    }
  });

  const preferredPort = options.port ?? 4580;
  const boundPort = await listenWithFallback(server, preferredPort);
  const url = `http://127.0.0.1:${boundPort}`;

  if (options.openBrowser !== false) {
    tryOpenBrowser(url);
  }

  return {
    url,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

function listenWithFallback(
  server: http.Server,
  startPort: number
): Promise<number> {
  return new Promise((resolve, reject) => {
    let port = startPort;
    let attempts = 0;

    const tryListen = () => {
      const onError = (err: NodeJS.ErrnoException) => {
        if (err.code === 'EADDRINUSE' && attempts < 15) {
          attempts++;
          port++;
          server.removeListener('error', onError);
          tryListen();
        } else {
          reject(err);
        }
      };
      server.once('error', onError);
      server.listen(port, '127.0.0.1', () => {
        server.removeListener('error', onError);
        const addr = server.address();
        resolve(typeof addr === 'object' && addr ? addr.port : port);
      });
    };

    tryListen();
  });
}
