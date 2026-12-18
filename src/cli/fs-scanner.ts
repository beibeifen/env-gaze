import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { isCodeFilePath, normalizePosixPath } from '../core/code-analyzer.js';
import { classifySecretValue } from '../core/config-parsers.js';
import type { VirtualFile } from '../core/types.js';

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.astro',
  '.output',
  '.vercel',
  '.netlify',
  '.turbo',
  'dist',
  'build',
  'out',
  'coverage',
  '.cache',
  '.venv',
  'venv',
  '__pycache__',
  'target',
  'vendor',
]);

const MAX_FILE_BYTES = 512 * 1024; // 512 KB

function shouldIncludeFile(relPosixPath: string): boolean {
  const base = relPosixPath.split('/').pop() ?? relPosixPath;

  if (isCodeFilePath(relPosixPath)) return true;
  if (
    base === 'package.json' ||
    base === 'tsconfig.json' ||
    base === 'jsconfig.json' ||
    base === '.gitignore' ||
    base === 'turbo.json' ||
    base === 'vercel.json' ||
    base === 'wrangler.toml' ||
    base === 'netlify.toml' ||
    base === 'index.html'
  ) {
    return true;
  }
  if (/^\.env(?:\.[A-Za-z0-9_-]+)?$/.test(base)) return true;
  if (/^(?:docker-compose|compose)(?:\.[A-Za-z0-9_-]+)?\.ya?ml$/i.test(base)) return true;
  if (/^Dockerfile(?:\.[A-Za-z0-9_-]+)?$/i.test(base)) return true;
  if (/^\.github\/workflows\/.+\.ya?ml$/i.test(relPosixPath)) return true;

  return false;
}

export interface ScanDirectoryOptions {
  ignorePrefixes?: string[];
}

export async function scanLocalDirectory(
  rootDir: string,
  options: ScanDirectoryOptions = {}
): Promise<VirtualFile[]> {
  const resolvedRoot = path.resolve(rootDir);
  const results: VirtualFile[] = [];
  const ignorePrefixes = (options.ignorePrefixes ?? [])
    .map((p) => normalizePosixPath(p).replace(/\/+$/, ''))
    .filter(Boolean);

  function isIgnoredByPrefix(relPosix: string): boolean {
    return ignorePrefixes.some(
      (prefix) => relPosix === prefix || relPosix.startsWith(`${prefix}/`)
    );
  }

  async function walk(currentDir: string): Promise<void> {
    let entries;
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }

    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = normalizePosixPath(path.relative(resolvedRoot, fullPath));
      if (isIgnoredByPrefix(relPosix)) continue;

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;
        // Skip hidden folders except `.github`
        if (entry.name.startsWith('.') && entry.name !== '.github') continue;
        await walk(fullPath);
      } else if (entry.isFile()) {
        if (!shouldIncludeFile(relPosix)) continue;
        try {
          const stat = await fs.stat(fullPath);
          if (stat.size > MAX_FILE_BYTES) continue;
          const content = await fs.readFile(fullPath, 'utf8');
          // Skip files containing NUL bytes (binary)
          if (content.includes('\0')) continue;
          results.push({ path: relPosix, content });
        } catch {
          // Ignore unreadable files
        }
      }
    }
  }

  await walk(resolvedRoot);
  results.sort((a, b) => a.path.localeCompare(b.path));
  return results;
}

/**
 * Redacts live values inside `.env*` files before embedding VirtualFile[] into
 * shareable HTML exports or browser UI payloads, ensuring secrets never leak.
 */
export function redactVirtualFilesForShareableUi(
  files: VirtualFile[]
): VirtualFile[] {
  return files.map((file) => {
    const base = file.path.split('/').pop() ?? file.path;
    const isExample = /^\.env\.(?:example|sample|template|defaults|dist)$/i.test(base);
    const isLiveEnv = !isExample && /^\.env(?:\.[A-Za-z0-9_-]+)?$/.test(base);
    if (!isLiveEnv) return file;

    const redactedLines = file.content.split(/\r?\n/).map((line) => {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) return line;
      const m = line.match(/^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)(.*)$/);
      if (!m) return line;
      const prefix = m[1]!;
      const varName = m[2]!;
      const rawVal = m[3]!.trim().replace(/^['"]|['"]$/g, '');
      const meta = classifySecretValue(varName, rawVal);
      if (meta.isPlaceholder || !meta.hasValue) return line;
      return `${prefix}"${meta.maskedPreview} [REDACTED]"`;
    });

    return {
      path: file.path,
      content: redactedLines.join('\n'),
    };
  });
}
