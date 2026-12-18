import { isSystemBuiltinEnv, sanitizeJsTsSource } from './code-analyzer.js';
import type { ConfigEntry, ConfigSurfaceKind, VirtualFile } from './types.js';

const PLACEHOLDER_PATTERNS = [
  /^$/,
  /^your[_-]/i,
  /[_-]here$/i,
  /^replace[_-]/i,
  /^changeme$/i,
  /^todo$/i,
  /^xxx+$/i,
  /^<[^>]+>$/,
  /^\$\{[^}]+\}$/,
  /^example/i,
  /^placeholder/i,
  /^dummy/i,
  /^test[_-]?(?:key|secret|token)?$/i,
  /^sk-\.\.\./i,
  /^\*+$/,
];

const KNOWN_SECRET_PREFIXES = [
  'sk-proj-',
  'sk-live-',
  'sk-demo-',
  'sk_demo_',
  'sk-ant-',
  'sk-',
  'rk_live_',
  'whsec_',
  'ghp_',
  'gho_',
  'github_pat_',
  'glpat-',
  'xoxb-',
  'xoxp-',
  'AKIA',
  'ASIA',
  'AIzaSy',
  'eyJhbGci',
  'SG.',
  're_',
];

export function isSensitiveVarName(name: string): boolean {
  if (/^(?:NEXT_PUBLIC_|VITE_|PUBLIC_|REACT_APP_|EXPO_PUBLIC_|NUXT_PUBLIC_)/.test(name)) {
    // Unless someone mistakenly prefixed a secret key name!
    return /(?:SECRET|PRIVATE|PASSWORD|PASSWD|DATABASE_URL|DB_URL|SERVICE_ROLE|ADMIN_TOKEN|WEBHOOK_SECRET|OPENAI_API_KEY|ANTHROPIC_API_KEY)/i.test(
      name
    );
  }
  return /(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|PWD|AUTH|PRIVATE|CREDENTIAL|DATABASE_URL|DB_URL|REDIS_URL|MONGO_URI|WEBHOOK|DSN|SIGNING|CERT|SALT)/i.test(
    name
  );
}

function shannonEntropy(str: string): number {
  if (!str) return 0;
  const freq = new Map<string, number>();
  for (const ch of str) {
    freq.set(ch, (freq.get(ch) ?? 0) + 1);
  }
  let ent = 0;
  for (const count of freq.values()) {
    const p = count / str.length;
    ent -= p * Math.log2(p);
  }
  return ent;
}

export function classifySecretValue(
  varName: string,
  rawValue: string
): {
  hasValue: boolean;
  isPlaceholder: boolean;
  looksLikeLiveSecret: boolean;
  maskedPreview: string;
} {
  const val = rawValue.trim();
  if (!val) {
    return {
      hasValue: false,
      isPlaceholder: true,
      looksLikeLiveSecret: false,
      maskedPreview: '(empty)',
    };
  }

  const isPlaceholder = PLACEHOLDER_PATTERNS.some((re) => re.test(val));
  if (isPlaceholder) {
    return {
      hasValue: true,
      isPlaceholder: true,
      looksLikeLiveSecret: false,
      maskedPreview: val.length > 24 ? `${val.slice(0, 21)}...` : val,
    };
  }

  const matchedPrefix = KNOWN_SECRET_PREFIXES.find((p) => val.startsWith(p));
  const highEntropy =
    val.length >= 20 &&
    !/^https?:\/\/localhost/i.test(val) &&
    shannonEntropy(val) >= 3.7 &&
    isSensitiveVarName(varName);

  const dbWithInlineCreds =
    /^(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis(?:s)?):\/\/[^:]+:[^@]+@(?!localhost|127\.0\.0\.1)/i.test(
      val
    );

  const looksLikeLiveSecret =
    Boolean(matchedPrefix) || highEntropy || dbWithInlineCreds;

  // Never expose actual secret values in reports or UI!
  let maskedPreview: string;
  if (looksLikeLiveSecret || isSensitiveVarName(varName)) {
    const visiblePrefix = matchedPrefix
      ? matchedPrefix
      : val.slice(0, Math.min(3, val.length));
    maskedPreview = `${visiblePrefix}•••••• (len:${val.length})`;
  } else {
    maskedPreview = val.length > 28 ? `${val.slice(0, 25)}...` : val;
  }

  return {
    hasValue: true,
    isPlaceholder: false,
    looksLikeLiveSecret,
    maskedPreview,
  };
}

function isDotEnvExampleFile(path: string): boolean {
  const base = path.split('/').pop() ?? path;
  return /^\.env\.(?:example|sample|template|defaults|dist)$/i.test(base);
}

function isDotEnvLiveFile(path: string): boolean {
  const base = path.split('/').pop() ?? path;
  if (isDotEnvExampleFile(base)) return false;
  return /^\.env(?:\.[A-Za-z0-9_-]+)?$/.test(base);
}

function parseDotEnvContent(
  file: VirtualFile,
  surface: 'dotenv' | 'dotenv-example'
): ConfigEntry[] {
  const entries: ConfigEntry[] = [];
  const lines = file.content.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.trim();
    if (!raw || raw.startsWith('#')) continue;
    const m = raw.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    const name = m[1]!;
    let valuePart = m[2]!.trim();

    if (
      (valuePart.startsWith('"') && valuePart.endsWith('"')) ||
      (valuePart.startsWith("'") && valuePart.endsWith("'"))
    ) {
      valuePart = valuePart.slice(1, -1);
    } else {
      // Strip unquoted inline comment `FOO=bar # comment`
      const hashIdx = valuePart.indexOf(' #');
      if (hashIdx >= 0) {
        valuePart = valuePart.slice(0, hashIdx).trim();
      }
    }

    const meta = classifySecretValue(name, valuePart);
    entries.push({
      name,
      surface,
      file: file.path,
      line: i + 1,
      ...meta,
    });
  }

  return entries;
}

function parseDockerComposeFile(file: VirtualFile): ConfigEntry[] {
  const entries: ConfigEntry[] = [];
  const lines = file.content.split(/\r?\n/);
  const seen = new Set<string>();

  const addVar = (name: string, line: number, val = '') => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || isSystemBuiltinEnv(name)) return;
    const key = `${name}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    const meta = classifySecretValue(name, val);
    entries.push({
      name,
      surface: 'docker',
      file: file.path,
      line,
      ...meta,
    });
  };

  let inEnvBlock = false;
  let envIndent = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const stripped = raw.replace(/#.*$/, '');
    if (!stripped.trim()) continue;

    // Host variable interpolation `${VAR}` or `${VAR:-default}` anywhere in compose
    const interpRe = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(?::-|-|\?|\+)([^}]*))?\}/g;
    let im: RegExpExecArray | null;
    while ((im = interpRe.exec(stripped)) !== null) {
      addVar(im[1]!, i + 1, im[2] ?? '${...}');
    }

    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    if (/^\s*environment\s*:\s*$/.test(stripped)) {
      inEnvBlock = true;
      envIndent = indent;
      continue;
    }

    if (inEnvBlock) {
      if (indent <= envIndent) {
        inEnvBlock = false;
      } else {
        // Array style `- KEY=VAL` or `- KEY`
        const arrMatch = stripped.match(/^\s*-\s*([A-Za-z_][A-Za-z0-9_]*)(?:=(.*))?$/);
        if (arrMatch) {
          addVar(arrMatch[1]!, i + 1, (arrMatch[2] ?? '').trim());
          continue;
        }
        // Map style `KEY: VAL`
        const mapMatch = stripped.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/);
        if (mapMatch) {
          addVar(mapMatch[1]!, i + 1, mapMatch[2]!.trim().replace(/^['"]|['"]$/g, ''));
          continue;
        }
      }
    }
  }

  return entries;
}

function parseDockerfile(file: VirtualFile): ConfigEntry[] {
  const entries: ConfigEntry[] = [];
  const lines = file.content.split(/\r?\n/);

  lines.forEach((raw, idx) => {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.startsWith('#')) return;
    const m = trimmed.match(/^(?:ENV|ARG)\s+([A-Za-z_][A-Za-z0-9_]*)(?:[=\s]+(.*))?$/i);
    if (!m) return;
    const name = m[1]!;
    if (isSystemBuiltinEnv(name)) return;
    const val = (m[2] ?? '').trim().replace(/^['"]|['"]$/g, '');
    const meta = classifySecretValue(name, val);
    entries.push({
      name,
      surface: 'docker',
      file: file.path,
      line: idx + 1,
      ...meta,
    });
  });

  return entries;
}

function parseGitHubWorkflowFile(file: VirtualFile): ConfigEntry[] {
  const entries: ConfigEntry[] = [];
  const lines = file.content.split(/\r?\n/);
  const seen = new Set<string>();

  const addVar = (name: string, line: number, preview: string) => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || isSystemBuiltinEnv(name)) return;
    if (name.startsWith('GITHUB_')) return;
    const key = `${name}:${line}`;
    if (seen.has(key)) return;
    seen.add(key);
    entries.push({
      name,
      surface: 'github-actions',
      file: file.path,
      line,
      hasValue: true,
      isPlaceholder: true,
      looksLikeLiveSecret: false,
      maskedPreview: preview,
    });
  };

  let inEnvBlock = false;
  let envIndent = 0;

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const stripped = raw.replace(/#.*$/, '');
    if (!stripped.trim()) continue;

    // `${{ secrets.FOO }}` or `${{ vars.FOO }}`
    const exprRe = /\$\{\{\s*(secrets|vars)\.([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
    let em: RegExpExecArray | null;
    while ((em = exprRe.exec(stripped)) !== null) {
      addVar(em[2]!, i + 1, `${em[1]}.${em[2]}`);
    }

    const indent = raw.match(/^\s*/)?.[0].length ?? 0;
    if (/^\s*env\s*:\s*$/.test(stripped)) {
      inEnvBlock = true;
      envIndent = indent;
      continue;
    }

    if (inEnvBlock) {
      if (indent <= envIndent) {
        inEnvBlock = false;
      } else {
        const kv = stripped.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/);
        if (kv) {
          addVar(kv[1]!, i + 1, kv[2]!.trim() || '(env)');
        }
      }
    }
  }

  return entries;
}

function findLineNumberOfKey(content: string, needle: string): number {
  const idx = content.indexOf(needle);
  if (idx < 0) return 1;
  let line = 1;
  for (let i = 0; i < idx; i++) {
    if (content.charCodeAt(i) === 10) line++;
  }
  return line;
}

function parseTurboJson(file: VirtualFile): ConfigEntry[] {
  const entries: ConfigEntry[] = [];
  const seen = new Set<string>();
  try {
    const clean = sanitizeJsTsSource(file.content).cleanCode.replace(
      /,\s*([}\]])/g,
      '$1'
    );
    const data = JSON.parse(clean) as {
      globalEnv?: string[];
      globalPassThroughEnv?: string[];
      tasks?: Record<string, { env?: string[]; passThroughEnv?: string[] }>;
      pipeline?: Record<string, { env?: string[]; passThroughEnv?: string[] }>;
    };

    const collect = (arr: string[] | undefined, label: string) => {
      if (!Array.isArray(arr)) return;
      for (const rawItem of arr) {
        const name = rawItem.replace(/^!/, '').replace(/\*.*$/, '');
        if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
        if (seen.has(name)) continue;
        seen.add(name);
        entries.push({
          name,
          surface: 'turborepo',
          file: file.path,
          line: findLineNumberOfKey(file.content, rawItem),
          hasValue: true,
          isPlaceholder: true,
          looksLikeLiveSecret: false,
          maskedPreview: label,
        });
      }
    };

    collect(data.globalEnv, 'globalEnv');
    collect(data.globalPassThroughEnv, 'globalPassThroughEnv');
    const tasks = data.tasks ?? data.pipeline ?? {};
    for (const [taskName, taskCfg] of Object.entries(tasks)) {
      collect(taskCfg?.env, `tasks.${taskName}.env`);
      collect(taskCfg?.passThroughEnv, `tasks.${taskName}.passThroughEnv`);
    }
  } catch {
    // Ignore malformed JSON
  }
  return entries;
}

function parseCloudConfig(file: VirtualFile): ConfigEntry[] {
  const entries: ConfigEntry[] = [];
  const base = file.path.split('/').pop() ?? file.path;

  if (base === 'vercel.json') {
    try {
      const clean = sanitizeJsTsSource(file.content).cleanCode.replace(
        /,\s*([}\]])/g,
        '$1'
      );
      const parsed = JSON.parse(clean) as {
        env?: Record<string, string>;
        build?: { env?: Record<string, string> };
      };
      const allEnv = { ...(parsed.env ?? {}), ...(parsed.build?.env ?? {}) };
      for (const [name, val] of Object.entries(allEnv)) {
        const meta = classifySecretValue(name, String(val));
        entries.push({
          name,
          surface: 'cloud',
          file: file.path,
          line: findLineNumberOfKey(file.content, name),
          ...meta,
        });
      }
    } catch {
      // Ignore malformed JSON
    }
  } else if (base === 'wrangler.toml' || base === 'netlify.toml') {
    const lines = file.content.split(/\r?\n/);
    let inVarsSection = false;
    lines.forEach((raw, idx) => {
      const stripped = raw.replace(/#.*$/, '').trim();
      if (!stripped) return;
      if (stripped.startsWith('[')) {
        inVarsSection = /^\[(?:vars|env\.[^\]]+\.vars|build\.environment)\]/i.test(
          stripped
        );
        return;
      }
      if (inVarsSection) {
        const kv = stripped.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
        if (kv) {
          const val = kv[2]!.trim().replace(/^['"]|['"]$/g, '');
          const meta = classifySecretValue(kv[1]!, val);
          entries.push({
            name: kv[1]!,
            surface: 'cloud',
            file: file.path,
            line: idx + 1,
            ...meta,
          });
        }
      }
    });
  }

  return entries;
}

export interface ParsedConfigsResult {
  entries: ConfigEntry[];
  configFilesCount: number;
  activeSurfaces: ConfigSurfaceKind[];
  gitignoreStatus: {
    hasGitignore: boolean;
    ignoresDotEnv: boolean;
    exposedSecretFiles: string[];
  };
}

export function parseAllConfigFiles(files: VirtualFile[]): ParsedConfigsResult {
  const entries: ConfigEntry[] = [];
  const activeSurfacesSet = new Set<ConfigSurfaceKind>();
  let configFilesCount = 0;

  for (const file of files) {
    const base = file.path.split('/').pop() ?? file.path;

    if (isDotEnvExampleFile(file.path)) {
      configFilesCount++;
      activeSurfacesSet.add('dotenv-example');
      entries.push(...parseDotEnvContent(file, 'dotenv-example'));
    } else if (isDotEnvLiveFile(file.path)) {
      configFilesCount++;
      activeSurfacesSet.add('dotenv');
      entries.push(...parseDotEnvContent(file, 'dotenv'));
    } else if (/^(?:docker-compose|compose)(?:\.[A-Za-z0-9_-]+)?\.ya?ml$/i.test(base)) {
      configFilesCount++;
      activeSurfacesSet.add('docker');
      entries.push(...parseDockerComposeFile(file));
    } else if (/^Dockerfile(?:\.[A-Za-z0-9_-]+)?$/i.test(base)) {
      configFilesCount++;
      activeSurfacesSet.add('docker');
      entries.push(...parseDockerfile(file));
    } else if (/^\.github\/workflows\/.+\.ya?ml$/i.test(file.path)) {
      configFilesCount++;
      activeSurfacesSet.add('github-actions');
      entries.push(...parseGitHubWorkflowFile(file));
    } else if (base === 'turbo.json') {
      configFilesCount++;
      activeSurfacesSet.add('turborepo');
      entries.push(...parseTurboJson(file));
    } else if (
      base === 'vercel.json' ||
      base === 'wrangler.toml' ||
      base === 'netlify.toml'
    ) {
      configFilesCount++;
      activeSurfacesSet.add('cloud');
      entries.push(...parseCloudConfig(file));
    }
  }

  // Check .gitignore protection for live .env files
  const gitignoreFile = files.find((f) => f.path === '.gitignore');
  const hasGitignore = Boolean(gitignoreFile);
  let ignoresDotEnv = false;

  if (gitignoreFile) {
    const rules = gitignoreFile.content
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    ignoresDotEnv = rules.some((r) =>
      /^(?:\/?\.env|\*\.env|\.env\*|\.env\.\*)$/.test(r)
    );
  }

  const liveDotEnvFilesWithSecrets = new Set<string>();
  for (const e of entries) {
    if (e.surface === 'dotenv' && (e.looksLikeLiveSecret || !e.isPlaceholder)) {
      liveDotEnvFilesWithSecrets.add(e.file);
    }
  }

  const exposedSecretFiles =
    !ignoresDotEnv && liveDotEnvFilesWithSecrets.size > 0
      ? Array.from(liveDotEnvFilesWithSecrets)
      : [];

  const surfaceOrder: ConfigSurfaceKind[] = [
    'dotenv',
    'dotenv-example',
    'docker',
    'github-actions',
    'turborepo',
    'cloud',
  ];

  return {
    entries,
    configFilesCount,
    activeSurfaces: surfaceOrder.filter((s) => activeSurfacesSet.has(s)),
    gitignoreStatus: {
      hasGitignore,
      ignoresDotEnv,
      exposedSecretFiles,
    },
  };
}
