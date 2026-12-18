import type {
  BoundaryKind,
  EnvReference,
  EnvSyntaxKind,
  FileNode,
  ImportEdge,
  VirtualFile,
} from './types.js';

const PUBLIC_ENV_PREFIXES = [
  'NEXT_PUBLIC_',
  'VITE_',
  'PUBLIC_',
  'REACT_APP_',
  'EXPO_PUBLIC_',
  'NUXT_PUBLIC_',
  'ASTRO_PUBLIC_',
  'STORYBOOK_',
];

const SYSTEM_BUILTINS = new Set([
  'NODE_ENV',
  'CI',
  'TZ',
  'PWD',
  'HOME',
  'USER',
  'PATH',
  'SHELL',
  'LANG',
  'TERM',
  'COLORTERM',
  'NO_COLOR',
  'FORCE_COLOR',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'NEXT_RUNTIME',
  'NEXT_PHASE',
  'MODE',
  'DEV',
  'PROD',
  'SSR',
  'BASE_URL',
  'npm_package_version',
  'npm_lifecycle_event',
]);

export function isPublicEnvName(name: string): boolean {
  return PUBLIC_ENV_PREFIXES.some((prefix) => name.startsWith(prefix));
}

export function isSystemBuiltinEnv(name: string): boolean {
  return SYSTEM_BUILTINS.has(name);
}

export function normalizePosixPath(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+/g, '/');
}

interface SanitizedSource {
  /** Comments replaced by spaces, preserving exact indices & newlines */
  cleanCode: string;
  /** Non-expression string literal body intervals [start, end) */
  stringRanges: Array<[number, number]>;
  /** Start offsets of each 1-based line */
  lineOffsets: number[];
}

/**
 * Single-pass JS/TS/JSX/TSX lexical scanner that strips `//` and `/* * /` comments
 * while preserving exact character positions and recording string literal spans
 * (handling template literal `${...}` expression nesting).
 */
export function sanitizeJsTsSource(source: string): SanitizedSource {
  const chars = Array.from(source);
  const len = chars.length;
  const out = chars.slice();
  const stringRanges: Array<[number, number]> = [];
  const lineOffsets: number[] = [0];

  for (let idx = 0; idx < len; idx++) {
    if (source.charCodeAt(idx) === 10) {
      lineOffsets.push(idx + 1);
    }
  }

  type Mode =
    | 'code'
    | 'single'
    | 'double'
    | 'template'
    | 'line-comment'
    | 'block-comment';

  let mode: Mode = 'code';
  let strStart = -1;
  const templateBraceStack: number[] = [];
  let braceDepth = 0;

  for (let i = 0; i < len; i++) {
    const ch = source[i]!;
    const next = i + 1 < len ? source[i + 1] : '';

    if (mode === 'code') {
      if (ch === '/' && next === '/') {
        out[i] = ' ';
        out[i + 1] = ' ';
        i++;
        mode = 'line-comment';
      } else if (ch === '/' && next === '*') {
        out[i] = ' ';
        out[i + 1] = ' ';
        i++;
        mode = 'block-comment';
      } else if (ch === "'") {
        mode = 'single';
        strStart = i + 1;
      } else if (ch === '"') {
        mode = 'double';
        strStart = i + 1;
      } else if (ch === '`') {
        mode = 'template';
        strStart = i + 1;
      } else if (ch === '{') {
        braceDepth++;
      } else if (ch === '}') {
        if (
          templateBraceStack.length > 0 &&
          braceDepth === templateBraceStack[templateBraceStack.length - 1]
        ) {
          templateBraceStack.pop();
          mode = 'template';
          strStart = i + 1;
        } else if (braceDepth > 0) {
          braceDepth--;
        }
      }
    } else if (mode === 'line-comment') {
      if (ch === '\n') {
        mode = 'code';
      } else if (ch !== '\r') {
        out[i] = ' ';
      }
    } else if (mode === 'block-comment') {
      if (ch === '*' && next === '/') {
        out[i] = ' ';
        out[i + 1] = ' ';
        i++;
        mode = 'code';
      } else if (ch !== '\n' && ch !== '\r') {
        out[i] = ' ';
      }
    } else if (mode === 'single') {
      if (ch === '\\') {
        i++;
      } else if (ch === "'" || ch === '\n') {
        stringRanges.push([strStart, i]);
        mode = 'code';
      }
    } else if (mode === 'double') {
      if (ch === '\\') {
        i++;
      } else if (ch === '"' || ch === '\n') {
        stringRanges.push([strStart, i]);
        mode = 'code';
      }
    } else if (mode === 'template') {
      if (ch === '\\') {
        i++;
      } else if (ch === '$' && next === '{') {
        stringRanges.push([strStart, i]);
        templateBraceStack.push(braceDepth);
        i++;
        mode = 'code';
      } else if (ch === '`') {
        stringRanges.push([strStart, i]);
        mode = 'code';
      }
    }
  }

  return {
    cleanCode: out.join(''),
    stringRanges,
    lineOffsets,
  };
}

function isInsideStringRange(
  offset: number,
  ranges: Array<[number, number]>
): boolean {
  let lo = 0;
  let hi = ranges.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const [start, end] = ranges[mid]!;
    if (offset < start) {
      hi = mid - 1;
    } else if (offset >= end) {
      lo = mid + 1;
    } else {
      return true;
    }
  }
  return false;
}

function offsetToLineCol(
  offset: number,
  lineOffsets: number[]
): { line: number; column: number } {
  let lo = 0;
  let hi = lineOffsets.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lineOffsets[mid]! <= offset) {
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const lineIdx = Math.max(0, hi);
  return {
    line: lineIdx + 1,
    column: offset - lineOffsets[lineIdx]! + 1,
  };
}

export interface PathAliasRule {
  prefix: string;
  targets: string[];
}

export function parseTsConfigAliases(files: VirtualFile[]): PathAliasRule[] {
  const configFile = files.find(
    (f) => f.path === 'tsconfig.json' || f.path === 'jsconfig.json'
  );
  const rules: PathAliasRule[] = [];

  if (configFile) {
    try {
      const stripped = sanitizeJsTsSource(configFile.content).cleanCode.replace(
        /,\s*([}\]])/g,
        '$1'
      );
      const parsed = JSON.parse(stripped) as {
        compilerOptions?: {
          baseUrl?: string;
          paths?: Record<string, string[]>;
        };
      };
      const baseUrl = parsed.compilerOptions?.baseUrl
        ? normalizePosixPath(parsed.compilerOptions.baseUrl)
        : '';
      const paths = parsed.compilerOptions?.paths ?? {};
      for (const [pattern, targets] of Object.entries(paths)) {
        if (!Array.isArray(targets) || targets.length === 0) continue;
        const prefix = pattern.endsWith('/*')
          ? pattern.slice(0, -1)
          : pattern;
        const normalizedTargets = targets.map((t) => {
          const cleanTarget = t.endsWith('/*') ? t.slice(0, -1) : t;
          const joined = baseUrl && baseUrl !== '.'
            ? `${baseUrl.replace(/\/$/, '')}/${cleanTarget}`
            : cleanTarget;
          return normalizePosixPath(joined);
        });
        rules.push({ prefix, targets: normalizedTargets });
      }
    } catch {
      // Fallback aliases added below
    }
  }

  // Common convention fallback if `@/` or `~/` was not explicitly parsed
  if (!rules.some((r) => r.prefix === '@/')) {
    rules.push({ prefix: '@/', targets: ['src/', ''] });
  }
  if (!rules.some((r) => r.prefix === '~/')) {
    rules.push({ prefix: '~/', targets: ['src/', ''] });
  }

  return rules;
}

const RESOLVE_EXTENSIONS = [
  '',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '/index.ts',
  '/index.tsx',
  '/index.js',
  '/index.jsx',
  '/index.mjs',
];

export function resolveImportSpecifier(
  fromFile: string,
  specifier: string,
  knownFiles: Set<string>,
  aliasRules: PathAliasRule[]
): string | null {
  const candidates: string[] = [];

  if (specifier.startsWith('./') || specifier.startsWith('../')) {
    const dirParts = fromFile.split('/');
    dirParts.pop();
    for (const seg of specifier.split('/')) {
      if (seg === '.' || seg === '') continue;
      if (seg === '..') {
        dirParts.pop();
      } else {
        dirParts.push(seg);
      }
    }
    candidates.push(dirParts.join('/'));
  } else if (specifier.startsWith('/')) {
    candidates.push(specifier.slice(1));
  } else {
    for (const rule of aliasRules) {
      if (specifier.startsWith(rule.prefix)) {
        const rest = specifier.slice(rule.prefix.length);
        for (const target of rule.targets) {
          candidates.push(normalizePosixPath(`${target}${rest}`));
        }
      }
    }
  }

  for (const base of candidates) {
    // Support NodeNext ESM imports like `./foo.js` -> `./foo.ts` / `./foo.tsx`
    const stemVariants = [base];
    if (base.endsWith('.js')) {
      const stem = base.slice(0, -3);
      stemVariants.push(`${stem}.ts`, `${stem}.tsx`);
    } else if (base.endsWith('.jsx')) {
      const stem = base.slice(0, -4);
      stemVariants.push(`${stem}.tsx`, `${stem}.ts`);
    }

    for (const variant of stemVariants) {
      for (const ext of RESOLVE_EXTENSIONS) {
        const probe = normalizePosixPath(`${variant}${ext}`);
        if (knownFiles.has(probe)) {
          return probe;
        }
      }
    }
  }

  return null;
}

function parseNamedSpecifiers(clause: string): {
  isAllTypeOnly: boolean;
  valueSymbols: string[];
} {
  const braceMatch = clause.match(/\{([\s\S]*?)\}/);
  if (!braceMatch) {
    return { isAllTypeOnly: false, valueSymbols: ['*'] };
  }
  const rawItems = braceMatch[1]!
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  if (rawItems.length === 0) {
    return { isAllTypeOnly: true, valueSymbols: [] };
  }

  const valueSymbols: string[] = [];
  for (const item of rawItems) {
    if (/^type\s+[A-Za-z0-9_$]/.test(item)) {
      continue;
    }
    const parts = item.split(/\s+as\s+/);
    const exportedName = parts[0]?.trim();
    if (exportedName) valueSymbols.push(exportedName);
  }

  // Check if there is also a default import outside `{ ... }`, e.g. `import Foo, { type Bar }`
  const beforeBrace = clause.slice(0, braceMatch.index).replace(/,/g, '').trim();
  if (beforeBrace && !beforeBrace.startsWith('type ')) {
    valueSymbols.unshift('default');
  }

  return {
    isAllTypeOnly: valueSymbols.length === 0,
    valueSymbols,
  };
}

function extractImports(
  filePath: string,
  rawLines: string[],
  sanitized: SanitizedSource,
  knownFiles: Set<string>,
  aliasRules: PathAliasRule[]
): { imports: ImportEdge[]; hasServerOnlyGuard: boolean } {
  const { cleanCode, stringRanges, lineOffsets } = sanitized;
  const imports: ImportEdge[] = [];
  let hasServerOnlyGuard = false;

  // 1. Static import / export ... from '...'
  const staticImportRe =
    /\b(import|export)\s+(?:(type)\s+)?(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]/g;
  let match: RegExpExecArray | null;

  while ((match = staticImportRe.exec(cleanCode)) !== null) {
    if (isInsideStringRange(match.index, stringRanges)) continue;

    const keyword = match[1]!;
    const explicitTypeKw = Boolean(match[2]);
    const clause = (match[3] ?? '').trim();
    const specifier = match[4]!.trim();

    // Guard against multi-statement greedy match across semicolons
    if (clause.includes(';') || clause.includes('import ') || clause.includes('export ')) {
      continue;
    }

    if (keyword === 'export' && !match[0].includes(' from ')) {
      continue;
    }

    if (
      specifier === 'server-only' ||
      specifier === '$env/static/private' ||
      specifier === '$env/dynamic/private'
    ) {
      hasServerOnlyGuard = true;
    }

    let isTypeOnly = explicitTypeKw;
    let importedSymbols: string[] = [];

    if (!isTypeOnly) {
      if (!clause) {
        // Side-effect import `import './polyfill'`
        importedSymbols = ['(side-effect)'];
      } else if (clause.includes('{')) {
        const parsed = parseNamedSpecifiers(clause);
        isTypeOnly = parsed.isAllTypeOnly;
        importedSymbols = parsed.valueSymbols;
      } else if (clause.startsWith('*')) {
        importedSymbols = ['*'];
      } else {
        importedSymbols = ['default'];
      }
    }

    const { line } = offsetToLineCol(match.index, lineOffsets);
    const resolved = resolveImportSpecifier(
      filePath,
      specifier,
      knownFiles,
      aliasRules
    );

    imports.push({
      from: filePath,
      to: resolved,
      rawSpecifier: specifier,
      line,
      snippet: (rawLines[line - 1] ?? '').trim(),
      isTypeOnly,
      isDynamic: false,
      importedSymbols,
    });
  }

  // 2. Dynamic `import('...')` and CommonJS `require('...')`
  const dynamicRe = /\b(import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)/g;
  while ((match = dynamicRe.exec(cleanCode)) !== null) {
    if (isInsideStringRange(match.index, stringRanges)) continue;
    const fn = match[1]!;
    const specifier = match[2]!.trim();
    if (specifier === 'server-only') {
      hasServerOnlyGuard = true;
    }
    const { line } = offsetToLineCol(match.index, lineOffsets);
    const resolved = resolveImportSpecifier(
      filePath,
      specifier,
      knownFiles,
      aliasRules
    );
    imports.push({
      from: filePath,
      to: resolved,
      rawSpecifier: specifier,
      line,
      snippet: (rawLines[line - 1] ?? '').trim(),
      isTypeOnly: false,
      isDynamic: fn === 'import',
      importedSymbols: ['*'],
    });
  }

  return { imports, hasServerOnlyGuard };
}

function detectFallbackAfterOffset(
  cleanCode: string,
  afterIndex: number
): { hasFallback: boolean; fallbackValue?: string } {
  const tail = cleanCode.slice(afterIndex, afterIndex + 120);
  const m = tail.match(/^\s*(?:\?\?|\|\|)\s*(?:['"`]([^'"`]*)['"`]|([0-9]+|true|false))/);
  if (!m) return { hasFallback: false };
  return {
    hasFallback: true,
    fallbackValue: m[1] ?? m[2],
  };
}

function extractJsTsEnvRefs(
  filePath: string,
  rawLines: string[],
  sanitized: SanitizedSource
): EnvReference[] {
  const { cleanCode, stringRanges, lineOffsets } = sanitized;
  const refs: EnvReference[] = [];
  const seenKeyAtLine = new Set<string>();

  const pushRef = (
    name: string,
    offset: number,
    syntax: EnvSyntaxKind,
    hasFallback: boolean,
    fallbackValue?: string
  ) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
    const { line, column } = offsetToLineCol(offset, lineOffsets);
    const dedup = `${name}:${line}`;
    if (seenKeyAtLine.has(dedup)) return;
    seenKeyAtLine.add(dedup);

    refs.push({
      name,
      file: filePath,
      line,
      column,
      snippet: (rawLines[line - 1] ?? '').trim().slice(0, 160),
      syntax,
      hasFallback,
      fallbackValue,
      isPublicPrefix: isPublicEnvName(name),
      isSystemBuiltin: isSystemBuiltinEnv(name),
    });
  };

  let match: RegExpExecArray | null;

  // 1. Direct dot access: process.env.VAR / import.meta.env.VAR / Bun.env.VAR
  const dotEnvRe = /\b(process\.env|import\.meta\.env|Bun\.env)\.([A-Za-z_][A-Za-z0-9_]*)\b/g;
  while ((match = dotEnvRe.exec(cleanCode)) !== null) {
    if (isInsideStringRange(match.index, stringRanges)) continue;
    const obj = match[1]!;
    const varName = match[2]!;
    const syntax: EnvSyntaxKind =
      obj === 'import.meta.env'
        ? 'import.meta.env'
        : obj === 'Bun.env'
          ? 'Bun.env'
          : 'process.env';
    const fb = detectFallbackAfterOffset(cleanCode, match.index + match[0].length);
    pushRef(varName, match.index, syntax, fb.hasFallback, fb.fallbackValue);
  }

  // 2. Bracket access: process.env['VAR'] / import.meta.env['VAR'] / Bun.env['VAR']
  const bracketEnvRe =
    /\b(process\.env|import\.meta\.env|Bun\.env)\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g;
  while ((match = bracketEnvRe.exec(cleanCode)) !== null) {
    if (isInsideStringRange(match.index, stringRanges)) continue;
    const obj = match[1]!;
    const varName = match[2]!;
    const syntax: EnvSyntaxKind =
      obj === 'import.meta.env'
        ? 'import.meta.env'
        : obj === 'Bun.env'
          ? 'Bun.env'
          : 'process.env';
    const fb = detectFallbackAfterOffset(cleanCode, match.index + match[0].length);
    pushRef(varName, match.index, syntax, fb.hasFallback, fb.fallbackValue);
  }

  // 3. Destructuring: const { A, B = 'x', C: alias = 3000 } = process.env / import.meta.env
  const destructRe =
    /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*(process\.env|import\.meta\.env|Bun\.env)\b/g;
  while ((match = destructRe.exec(cleanCode)) !== null) {
    if (isInsideStringRange(match.index, stringRanges)) continue;
    const rawProps = match[1]!;
    const obj = match[2]!;
    const syntax: EnvSyntaxKind =
      obj === 'import.meta.env'
        ? 'import.meta.env-destructured'
        : 'process.env-destructured';

    for (const prop of rawProps.split(',')) {
      const trimmed = prop.trim();
      if (!trimmed || trimmed.startsWith('...')) continue;
      // Handle `VAR_NAME: localAlias = 'default'` or `VAR_NAME = 'default'`
      const propMatch = trimmed.match(
        /^([A-Za-z_][A-Za-z0-9_]*)(?:\s*:\s*[A-Za-z_$][A-Za-z0-9_$]*)?(?:\s*=\s*(?:['"`]([^'"`]*)['"`]|([^\s,]+)))?/
      );
      if (!propMatch) continue;
      const varName = propMatch[1]!;
      const defaultVal = propMatch[2] ?? propMatch[3];
      const propOffset = match.index + match[0].indexOf(varName);
      pushRef(
        varName,
        propOffset >= match.index ? propOffset : match.index,
        syntax,
        defaultVal !== undefined,
        defaultVal
      );
    }
  }

  // 4. Deno.env.get('VAR')
  const denoRe = /\bDeno\.env\.get\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\)/g;
  while ((match = denoRe.exec(cleanCode)) !== null) {
    if (isInsideStringRange(match.index, stringRanges)) continue;
    const fb = detectFallbackAfterOffset(cleanCode, match.index + match[0].length);
    pushRef(match[1]!, match.index, 'Deno.env', fb.hasFallback, fb.fallbackValue);
  }

  return refs;
}

function extractPythonEnvRefs(filePath: string, content: string): EnvReference[] {
  const lines = content.split(/\r?\n/);
  const refs: EnvReference[] = [];
  const patterns: Array<{ re: RegExp }> = [
    { re: /\bos\.environ\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]/g },
    {
      re: /\bos\.(?:environ\.get|getenv)\(\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"](?:\s*,\s*(?:['"]([^'"]*)['"]|([^),\s]+)))?\s*\)/g,
    },
  ];

  lines.forEach((rawLine, idx) => {
    const commentIdx = rawLine.indexOf('#');
    const codePart = commentIdx >= 0 ? rawLine.slice(0, commentIdx) : rawLine;
    for (const { re } of patterns) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(codePart)) !== null) {
        const name = m[1]!;
        const fallback = m[2] ?? m[3];
        refs.push({
          name,
          file: filePath,
          line: idx + 1,
          column: m.index + 1,
          snippet: rawLine.trim().slice(0, 160),
          syntax: 'python-os.environ',
          hasFallback: fallback !== undefined && fallback !== 'None',
          fallbackValue: fallback !== 'None' ? fallback : undefined,
          isPublicPrefix: isPublicEnvName(name),
          isSystemBuiltin: isSystemBuiltinEnv(name),
        });
      }
    }
  });

  return refs;
}

function detectTopLevelDirective(
  cleanCode: string
): 'use client' | 'use server' | null {
  const firstChunk = cleanCode.slice(0, 600).trimStart();
  const m = firstChunk.match(/^['"](use client|use server)['"]\s*;?/);
  if (!m) return null;
  return m[1] as 'use client' | 'use server';
}

export interface ProjectFrameworkHints {
  isNextJs: boolean;
  isViteSpa: boolean;
  htmlClientEntries: Set<string>;
}

export function detectFrameworkHints(
  files: VirtualFile[],
  knownFiles: Set<string>
): ProjectFrameworkHints {
  const hasNextConfig = files.some((f) =>
    /^(?:next\.config\.(?:js|mjs|ts|cjs)|src\/app\/layout\.tsx|app\/layout\.tsx)$/.test(
      f.path
    )
  );
  const pkgJson = files.find((f) => f.path === 'package.json');
  let pkgHasNext = false;
  let pkgHasVite = false;
  if (pkgJson) {
    pkgHasNext = /"next"\s*:/.test(pkgJson.content);
    pkgHasVite = /"vite"\s*:/.test(pkgJson.content);
  }

  const htmlClientEntries = new Set<string>();
  for (const f of files) {
    if (f.path.endsWith('index.html')) {
      const scriptRe = /<script\b[^>]*\bsrc=['"]([^'"]+)['"][^>]*>/gi;
      let m: RegExpExecArray | null;
      while ((m = scriptRe.exec(f.content)) !== null) {
        const src = normalizePosixPath(m[1]!);
        if (knownFiles.has(src)) {
          htmlClientEntries.add(src);
        }
      }
    }
  }

  const isNextJs = hasNextConfig || pkgHasNext;
  const isViteSpa = !isNextJs && (pkgHasVite || htmlClientEntries.size > 0);

  return { isNextJs, isViteSpa, htmlClientEntries };
}

function classifyFileBoundary(
  filePath: string,
  directive: 'use client' | 'use server' | null,
  hasServerOnlyGuard: boolean,
  hints: ProjectFrameworkHints
): { boundary: BoundaryKind; reason: string } {
  if (directive === 'use client') {
    return { boundary: 'client', reason: 'Has "use client" directive' };
  }
  if (hasServerOnlyGuard) {
    return { boundary: 'server-guarded', reason: 'Imports "server-only" guard' };
  }
  if (directive === 'use server') {
    return { boundary: 'server-guarded', reason: 'Has "use server" directive' };
  }
  if (hints.htmlClientEntries.has(filePath)) {
    return { boundary: 'client', reason: 'Browser HTML <script> entrypoint' };
  }
  if (/\.(?:vue|svelte)$/.test(filePath)) {
    return { boundary: 'client', reason: 'Frontend UI component' };
  }

  // Server-only paths & config files
  if (
    /(?:^|\/)(?:app\/api\/.*\/route|pages\/api\/.*|server\/.*|backend\/.*|scripts\/.*|prisma\/.*|drizzle\/.*|migrations\/.*)\.[A-Za-z]+$/.test(
      filePath
    ) ||
    /(?:^|\/)(?:middleware|instrumentation)\.(?:ts|js|mjs)$/.test(filePath) ||
    /\.(?:config|setup)\.(?:ts|js|mjs|cjs)$/.test(filePath) ||
    filePath.endsWith('.py')
  ) {
    return { boundary: 'server', reason: 'Server route, script, or backend file' };
  }

  // Next.js Pages Router UI pages (excluding _document and api)
  if (
    /(?:^|\/)pages\/(?!api\/|_document\.)[^/]+.*\.(?:tsx|jsx)$/.test(filePath)
  ) {
    return { boundary: 'client', reason: 'Next.js Pages Router client bundle' };
  }

  // Pure Vite / React SPA client entrypoints & components
  if (
    hints.isViteSpa &&
    /^(?:src\/)?(?:main|index|App)\.(?:tsx|jsx|ts|js)$/.test(filePath)
  ) {
    return { boundary: 'client', reason: 'Vite SPA client entrypoint' };
  }

  return { boundary: 'shared', reason: 'Shared / isomorphic module' };
}

const CODE_FILE_RE = /\.(?:ts|tsx|js|jsx|mjs|cjs|vue|svelte|py)$/;

export function isCodeFilePath(filePath: string): boolean {
  if (!CODE_FILE_RE.test(filePath)) return false;
  if (filePath.endsWith('.d.ts')) return false;
  return true;
}

export function analyzeCodeFiles(files: VirtualFile[]): FileNode[] {
  const codeFiles = files.filter((f) => isCodeFilePath(f.path));
  const knownFiles = new Set(codeFiles.map((f) => f.path));
  const aliasRules = parseTsConfigAliases(files);
  const hints = detectFrameworkHints(files, knownFiles);

  const nodes: FileNode[] = [];

  for (const file of codeFiles) {
    if (file.path.endsWith('.py')) {
      const envRefs = extractPythonEnvRefs(file.path, file.content);
      nodes.push({
        path: file.path,
        boundary: 'server',
        boundaryReason: 'Python backend module',
        hasServerOnlyGuard: false,
        envRefs,
        imports: [],
      });
      continue;
    }

    // For Vue/Svelte SFCs, inspect script blocks while preserving line numbers
    let sourceToScan = file.content;
    if (file.path.endsWith('.vue') || file.path.endsWith('.svelte')) {
      sourceToScan = maskNonScriptBlocksInSfc(file.content);
    }

    const rawLines = file.content.split(/\r?\n/);
    const sanitized = sanitizeJsTsSource(sourceToScan);
    const directive = detectTopLevelDirective(sanitized.cleanCode);
    const { imports, hasServerOnlyGuard } = extractImports(
      file.path,
      rawLines,
      sanitized,
      knownFiles,
      aliasRules
    );
    const envRefs = extractJsTsEnvRefs(file.path, rawLines, sanitized);
    const { boundary, reason } = classifyFileBoundary(
      file.path,
      directive,
      hasServerOnlyGuard,
      hints
    );

    nodes.push({
      path: file.path,
      boundary,
      boundaryReason: reason,
      hasServerOnlyGuard,
      envRefs,
      imports,
    });
  }

  return nodes;
}

function maskNonScriptBlocksInSfc(sfc: string): string {
  // Replace characters outside <script ...>...</script> with spaces while keeping \n
  const out: string[] = Array.from(sfc).map((ch) =>
    ch === '\n' || ch === '\r' ? ch : ' '
  );
  const scriptRe = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = scriptRe.exec(sfc)) !== null) {
    const bodyStart = m.index + m[0].indexOf('>') + 1;
    const body = m[1]!;
    for (let i = 0; i < body.length; i++) {
      out[bodyStart + i] = body[i]!;
    }
  }
  return out.join('');
}
