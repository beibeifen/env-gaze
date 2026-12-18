export interface VirtualFile {
  /** POSIX-normalized relative path, e.g. "src/components/Chat.tsx" */
  path: string;
  content: string;
}

export type BoundaryKind = 'client' | 'server' | 'server-guarded' | 'shared';

export type EnvSyntaxKind =
  | 'process.env'
  | 'process.env-destructured'
  | 'import.meta.env'
  | 'import.meta.env-destructured'
  | 'Deno.env'
  | 'Bun.env'
  | 'cloudflare-env'
  | 'python-os.environ';

export interface EnvReference {
  name: string;
  file: string;
  line: number;
  column: number;
  snippet: string;
  syntax: EnvSyntaxKind;
  hasFallback: boolean;
  fallbackValue?: string;
  isPublicPrefix: boolean;
  isSystemBuiltin: boolean;
}

export interface ImportEdge {
  from: string;
  /** Resolved relative file path within the workspace, or null if external package */
  to: string | null;
  rawSpecifier: string;
  line: number;
  snippet: string;
  /** True for `import type { X }` or `export type { X }`, erased at runtime */
  isTypeOnly: boolean;
  isDynamic: boolean;
  importedSymbols: string[];
}

export interface FileNode {
  path: string;
  boundary: BoundaryKind;
  boundaryReason: string;
  hasServerOnlyGuard: boolean;
  envRefs: EnvReference[];
  imports: ImportEdge[];
}

export type ConfigSurfaceKind =
  | 'dotenv'
  | 'dotenv-example'
  | 'docker'
  | 'github-actions'
  | 'turborepo'
  | 'cloud';

export interface ConfigEntry {
  name: string;
  surface: ConfigSurfaceKind;
  file: string;
  line: number;
  hasValue: boolean;
  isPlaceholder: boolean;
  looksLikeLiveSecret: boolean;
  /** Redacted preview safe for reports & UI (never exposes raw secret) */
  maskedPreview: string;
}

export interface LeakHop {
  file: string;
  line: number;
  snippet: string;
  boundary: BoundaryKind;
  symbols?: string[];
}

export interface SecretLeakPath {
  id: string;
  envName: string;
  severity: 'critical' | 'high';
  kind:
    | 'client-import-chain'
    | 'direct-client-access'
    | 'public-prefix-secret'
    | 'server-only-violation';
  clientEntryFile: string;
  secretSourceFile: string;
  chain: LeakHop[];
  remediation: string;
  remediationZh: string;
}

export type IssueSeverity = 'critical' | 'warning' | 'info';

export type IssueCode =
  | 'CLIENT_SECRET_LEAK'
  | 'PUBLIC_PREFIX_SECRET'
  | 'SERVER_ONLY_VIOLATION'
  | 'UNIGNORED_ENV_SECRET'
  | 'MISSING_IN_EXAMPLE'
  | 'MISSING_IN_DEPLOY'
  | 'MISSING_IN_TURBO'
  | 'SUSPECTED_TYPO'
  | 'ZOMBIE_VARIABLE';

export interface DiagnosticIssue {
  id: string;
  code: IssueCode;
  severity: IssueSeverity;
  envName: string;
  title: string;
  titleZh: string;
  message: string;
  messageZh: string;
  file?: string;
  line?: number;
  suggestion: string;
  suggestionZh: string;
  relatedVar?: string;
}

export type VariableCategory =
  | 'public-client'
  | 'ai-api'
  | 'database-storage'
  | 'auth-security'
  | 'payment-webhook'
  | 'infra-runtime';

export interface VariableMatrixRow {
  name: string;
  category: VariableCategory;
  isPublicPrefix: boolean;
  isSystemBuiltin: boolean;
  looksSensitive: boolean;
  hasFallbackInCode: boolean;
  fallbackValue?: string;
  codeRefs: EnvReference[];
  reachedByClient: boolean;
  surfaces: Record<ConfigSurfaceKind, ConfigEntry[]>;
  status: 'leak' | 'drift' | 'typo' | 'zombie' | 'healthy';
  typoCandidate?: {
    target: string;
    distance: number;
    definedIn: string;
  };
  typoTargetOf?: string;
}

export interface GazeReport {
  projectName: string;
  scannedAt: string;
  durationMs: number;
  stats: {
    filesScanned: number;
    configFilesScanned: number;
    totalEnvVars: number;
    leakCount: number;
    criticalCount: number;
    warningCount: number;
    infoCount: number;
    activeSurfaces: ConfigSurfaceKind[];
  };
  healthScore: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';
  gitignoreStatus: {
    hasGitignore: boolean;
    ignoresDotEnv: boolean;
    exposedSecretFiles: string[];
  };
  files: FileNode[];
  leaks: SecretLeakPath[];
  matrix: VariableMatrixRow[];
  issues: DiagnosticIssue[];
  generated: {
    dotenvExample: string;
    zodSchema: string;
    t3EnvSchema: string;
    turboPatch?: string;
  };
}

export interface AnalyzeOptions {
  projectName?: string;
  includeSystemBuiltins?: boolean;
}
