import {
  analyzeCodeFiles,
  isPublicEnvName,
  isSystemBuiltinEnv,
  normalizePosixPath,
} from './code-analyzer.js';
import { isSensitiveVarName, parseAllConfigFiles } from './config-parsers.js';
import {
  categorizeVariable,
  generateDotEnvExample,
  generateT3EnvSchema,
  generateTurboEnvPatch,
  generateZodEnvSchema,
} from './generators.js';
import type {
  AnalyzeOptions,
  ConfigEntry,
  ConfigSurfaceKind,
  DiagnosticIssue,
  EnvReference,
  FileNode,
  LeakHop,
  SecretLeakPath,
  VariableMatrixRow,
  VirtualFile,
  GazeReport,
} from './types.js';

function levenshteinDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);

  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j]!;
      if (a[i - 1] === b[j - 1]) {
        dp[j] = prev;
      } else {
        dp[j] = 1 + Math.min(prev, dp[j]!, dp[j - 1]!);
      }
      prev = temp;
    }
  }
  return dp[n]!;
}

/**
 * Checks if `codeVar` (used in code, missing in configs) is likely a typo of
 * `configVar` (defined in configs, unused in code or nearby).
 */
function findTypoCandidate(
  codeVar: string,
  configOnlyOrDefinedVars: Map<string, string>
): { target: string; distance: number; definedIn: string } | undefined {
  if (codeVar.length < 5) return undefined;
  let best: { target: string; distance: number; definedIn: string } | undefined;

  for (const [candidate, definedIn] of configOnlyOrDefinedVars.entries()) {
    if (candidate === codeVar) continue;
    if (Math.abs(candidate.length - codeVar.length) > 3) continue;
    const dist = levenshteinDistance(codeVar, candidate);
    const maxDist = codeVar.length >= 12 ? 3 : 2;
    if (dist > 0 && dist <= maxDist) {
      if (!best || dist < best.distance) {
        best = { target: candidate, distance: dist, definedIn };
      }
    }
  }

  return best;
}

interface TraceResult {
  leaks: SecretLeakPath[];
  clientReachableFiles: Set<string>;
}

/**
 * Performs multi-hop BFS from every Client boundary file (`"use client"`, Vite HTML entry,
 * Pages Router UI page, Vue/Svelte component) across runtime value `ImportEdge`s
 * (ignoring compile-time erased `import type` edges!).
 */
function traceClientBundleLeaks(fileNodes: FileNode[]): TraceResult {
  const nodeMap = new Map<string, FileNode>();
  for (const fn of fileNodes) {
    nodeMap.set(fn.path, fn);
  }

  const clientRoots = fileNodes.filter((f) => f.boundary === 'client');
  const leaks: SecretLeakPath[] = [];
  const seenLeakKeys = new Set<string>();
  const clientReachableFiles = new Set<string>();

  // 1. Check for public-prefix secrets anywhere in code (e.g. NEXT_PUBLIC_STRIPE_SECRET_KEY)
  for (const fn of fileNodes) {
    for (const ref of fn.envRefs) {
      if (ref.isPublicPrefix && isSensitiveVarName(ref.name)) {
        const key = `public-secret:${ref.name}:${fn.path}`;
        if (seenLeakKeys.has(key)) continue;
        seenLeakKeys.add(key);
        leaks.push({
          id: `leak-${leaks.length + 1}`,
          envName: ref.name,
          severity: 'critical',
          kind: 'public-prefix-secret',
          clientEntryFile: fn.path,
          secretSourceFile: fn.path,
          chain: [
            {
              file: fn.path,
              line: ref.line,
              snippet: ref.snippet,
              boundary: fn.boundary,
            },
          ],
          remediation: `Remove the public client prefix from "${ref.name}" and move the API call to a Server Action or API Route. Public-prefixed variables are inlined directly into public browser JS bundles.`,
          remediationZh: `请移除 "${ref.name}" 的前端公开前缀（NEXT_PUBLIC_ / VITE_ 等），并将调用移至服务端 API Route 或 Server Action。带公开前缀的变量会被打包器明文内联进浏览器 JS 包！`,
        });
      }
    }
  }

  // 2. Multi-hop BFS from each client root to trace shortest leak paths
  for (const root of clientRoots) {
    clientReachableFiles.add(root.path);

    // Direct private env read inside a client file itself
    for (const ref of root.envRefs) {
      if (!ref.isPublicPrefix && !ref.isSystemBuiltin) {
        const key = `direct:${root.path}:${ref.name}`;
        if (!seenLeakKeys.has(key)) {
          seenLeakKeys.add(key);
          leaks.push({
            id: `leak-${leaks.length + 1}`,
            envName: ref.name,
            severity: isSensitiveVarName(ref.name) ? 'critical' : 'high',
            kind: 'direct-client-access',
            clientEntryFile: root.path,
            secretSourceFile: root.path,
            chain: [
              {
                file: root.path,
                line: ref.line,
                snippet: ref.snippet,
                boundary: root.boundary,
              },
            ],
            remediation: `"${root.path}" runs in the browser (${root.boundaryReason}) and directly reads private variable "${ref.name}". Move secret access to a server endpoint, or add a public prefix ONLY if the value is safe to expose publicly.`,
            remediationZh: `"${root.path}" 处于前端客户端边界（${root.boundaryReason}），却直接读取了私有变量 "${ref.name}"。请将密钥逻辑抽离到服务端接口，或仅在确认非敏感时改用公开前缀。`,
          });
        }
      }
    }

    // BFS queue storing path of hops from `root`
    interface QueueItem {
      currentFile: string;
      hops: LeakHop[];
    }

    const visitedFromRoot = new Set<string>([root.path]);
    const queue: QueueItem[] = [
      {
        currentFile: root.path,
        hops: [
          {
            file: root.path,
            line: 1,
            snippet: root.boundaryReason,
            boundary: root.boundary,
          },
        ],
      },
    ];

    while (queue.length > 0) {
      const { currentFile, hops } = queue.shift()!;
      const currNode = nodeMap.get(currentFile);
      if (!currNode) continue;

      for (const edge of currNode.imports) {
        // CRITICAL: TypeScript `import type` is erased at compile time and NEVER pulls runtime modules!
        if (edge.isTypeOnly || !edge.to) continue;

        const targetNode = nodeMap.get(edge.to);
        if (!targetNode) continue;

        clientReachableFiles.add(targetNode.path);

        // Build hop record showing exact import line in `currentFile` -> `targetNode`
        const updatedPrevHops = hops.slice();
        updatedPrevHops[updatedPrevHops.length - 1] = {
          ...updatedPrevHops[updatedPrevHops.length - 1]!,
          line: edge.line,
          snippet: edge.snippet,
          symbols: edge.importedSymbols,
        };

        // Check if target has `import 'server-only'` / `"use server"` violation
        if (
          targetNode.hasServerOnlyGuard &&
          targetNode.boundary === 'server-guarded' &&
          // Note: Next.js allows importing `"use server"` actions into client,
          // ONLY `import 'server-only'` crashes client bundle builds!
          targetNode.boundaryReason.includes('server-only')
        ) {
          const vKey = `server-only:${root.path}:${targetNode.path}`;
          if (!seenLeakKeys.has(vKey)) {
            seenLeakKeys.add(vKey);
            leaks.push({
              id: `leak-${leaks.length + 1}`,
              envName: '(server-only module)',
              severity: 'high',
              kind: 'server-only-violation',
              clientEntryFile: root.path,
              secretSourceFile: targetNode.path,
              chain: [
                ...updatedPrevHops,
                {
                  file: targetNode.path,
                  line: 1,
                  snippet: "import 'server-only'",
                  boundary: targetNode.boundary,
                },
              ],
              remediation: `Client module "${root.path}" transitively value-imports "${targetNode.path}" which is guarded by 'server-only'. Change the import to \`import type\` if only types are needed, or split shared pure helpers into a separate client-safe file.`,
              remediationZh: `客户端组件 "${root.path}" 通过运行时 import 链间接引入了受 'server-only' 保护的 "${targetNode.path}"（会导致构建报错）。如果仅使用类型请改为 \`import type\`，否则请将纯工具函数拆分到独立文件。`,
            });
          }
        }

        // Check if targetNode reads any private server env variables
        for (const ref of targetNode.envRefs) {
          if (!ref.isPublicPrefix && !ref.isSystemBuiltin) {
            const leakKey = `chain:${ref.name}:${targetNode.path}:${root.path}`;
            if (!seenLeakKeys.has(leakKey)) {
              seenLeakKeys.add(leakKey);
              const fullChain: LeakHop[] = [
                ...updatedPrevHops,
                {
                  file: targetNode.path,
                  line: ref.line,
                  snippet: ref.snippet,
                  boundary: targetNode.boundary,
                },
              ];

              leaks.push({
                id: `leak-${leaks.length + 1}`,
                envName: ref.name,
                severity: isSensitiveVarName(ref.name) ? 'critical' : 'high',
                kind: 'client-import-chain',
                clientEntryFile: root.path,
                secretSourceFile: targetNode.path,
                chain: fullChain,
                remediation: `Client bundle "${root.path}" pulls in "${targetNode.path}" (${fullChain.length - 1} hop${fullChain.length - 1 > 1 ? 's' : ''}), which reads private "${ref.name}". Extract pure client helpers out of "${targetNode.path}", use \`import type\` for TypeScript types, and add \`import 'server-only'\` to "${targetNode.path}".`,
                remediationZh: `前端组件 "${root.path}" 经过 ${fullChain.length - 1} 层 import 链把 "${targetNode.path}" 拖进了前端 Bundle，而后者读取了服务端私有变量 "${ref.name}"！请将前端复用的纯函数拆出，纯类型引用改为 \`import type\`，并在 "${targetNode.path}" 顶部加上 \`import 'server-only'\`。`,
              });
            }
          }
        }

        if (!visitedFromRoot.has(targetNode.path)) {
          visitedFromRoot.add(targetNode.path);
          queue.push({
            currentFile: targetNode.path,
            hops: [
              ...updatedPrevHops,
              {
                file: targetNode.path,
                line: 1,
                snippet: targetNode.boundaryReason,
                boundary: targetNode.boundary,
              },
            ],
          });
        }
      }
    }
  }

  return { leaks, clientReachableFiles };
}

function scoreToGrade(score: number): 'A+' | 'A' | 'B' | 'C' | 'D' | 'F' {
  if (score >= 96) return 'A+';
  if (score >= 88) return 'A';
  if (score >= 76) return 'B';
  if (score >= 62) return 'C';
  if (score >= 45) return 'D';
  return 'F';
}

export function analyzeWorkspace(
  rawFiles: VirtualFile[],
  options: AnalyzeOptions = {}
): GazeReport {
  const startTime = performance.now();

  const normalizedFiles: VirtualFile[] = rawFiles.map((f) => ({
    path: normalizePosixPath(f.path),
    content: f.content,
  }));

  const fileNodes = analyzeCodeFiles(normalizedFiles);
  const configResult = parseAllConfigFiles(normalizedFiles);
  const { leaks, clientReachableFiles } = traceClientBundleLeaks(fileNodes);

  // Aggregate all variable names across code and config surfaces
  const allVarNames = new Set<string>();
  const codeRefsByVar = new Map<string, EnvReference[]>();

  for (const fn of fileNodes) {
    for (const ref of fn.envRefs) {
      if (!options.includeSystemBuiltins && ref.isSystemBuiltin) continue;
      allVarNames.add(ref.name);
      const list = codeRefsByVar.get(ref.name) ?? [];
      list.push(ref);
      codeRefsByVar.set(ref.name, list);
    }
  }

  const configByVar = new Map<string, Record<ConfigSurfaceKind, ConfigEntry[]>>();
  const emptySurfaces = (): Record<ConfigSurfaceKind, ConfigEntry[]> => ({
    dotenv: [],
    'dotenv-example': [],
    docker: [],
    'github-actions': [],
    turborepo: [],
    cloud: [],
  });

  const definedInConfigMap = new Map<string, string>();

  for (const entry of configResult.entries) {
    if (!options.includeSystemBuiltins && isSystemBuiltinEnv(entry.name)) continue;
    allVarNames.add(entry.name);
    const map = configByVar.get(entry.name) ?? emptySurfaces();
    map[entry.surface].push(entry);
    configByVar.set(entry.name, map);
    if (!definedInConfigMap.has(entry.name)) {
      definedInConfigMap.set(entry.name, `${entry.file}:${entry.line}`);
    }
  }

  const leakedVars = new Set(
    leaks.filter((l) => l.kind !== 'server-only-violation').map((l) => l.envName)
  );

  const hasExampleSurface = configResult.activeSurfaces.includes('dotenv-example');
  const hasDeploySurface =
    configResult.activeSurfaces.includes('docker') ||
    configResult.activeSurfaces.includes('github-actions') ||
    configResult.activeSurfaces.includes('cloud');
  const hasTurboSurface = configResult.activeSurfaces.includes('turborepo');

  const issues: DiagnosticIssue[] = [];
  let issueSeq = 1;
  const nextIssueId = () => `ISS-${String(issueSeq++).padStart(3, '0')}`;

  // Add issues for each AST secret leak
  for (const leak of leaks) {
    const code =
      leak.kind === 'public-prefix-secret'
        ? 'PUBLIC_PREFIX_SECRET'
        : leak.kind === 'server-only-violation'
          ? 'SERVER_ONLY_VIOLATION'
          : 'CLIENT_SECRET_LEAK';
    const firstHop = leak.chain[0]!;
    const lastHop = leak.chain[leak.chain.length - 1]!;
    const chainStr = leak.chain.map((h) => h.file).join(' -> ');

    issues.push({
      id: nextIssueId(),
      code,
      severity: 'critical',
      envName: leak.envName,
      title:
        leak.kind === 'public-prefix-secret'
          ? `Secret key "${leak.envName}" exposed via public browser prefix`
          : leak.kind === 'server-only-violation'
            ? `Client component imports 'server-only' module "${leak.secretSourceFile}"`
            : `Private env "${leak.envName}" leaks into client bundle "${leak.clientEntryFile}"`,
      titleZh:
        leak.kind === 'public-prefix-secret'
          ? `敏感密钥 "${leak.envName}" 被错误加上了前端公开前缀`
          : leak.kind === 'server-only-violation'
            ? `前端组件通过运行时导入链引用了 'server-only' 模块 "${leak.secretSourceFile}"`
            : `服务端私有变量 "${leak.envName}" 顺着 import 链泄漏进前端包 "${leak.clientEntryFile}"`,
      message: `Import trace: ${chainStr} (reads ${leak.envName} at line ${lastHop.line}).`,
      messageZh: `污染传播链路：${chainStr}（在第 ${lastHop.line} 行读取 ${leak.envName}）。`,
      file: firstHop.file,
      line: firstHop.line,
      suggestion: leak.remediation,
      suggestionZh: leak.remediationZh,
    });
  }

  // Check unignored .env live secret exposure
  if (configResult.gitignoreStatus.exposedSecretFiles.length > 0) {
    const filesList = configResult.gitignoreStatus.exposedSecretFiles.join(', ');
    issues.push({
      id: nextIssueId(),
      code: 'UNIGNORED_ENV_SECRET',
      severity: 'critical',
      envName: '.env',
      title: `Live env file (${filesList}) is not protected by .gitignore`,
      titleZh: `包含真实配置的环境变量文件 (${filesList}) 未被加入 .gitignore`,
      message: `${filesList} contains non-placeholder values, and .gitignore does not ignore ".env". Running "git add ." risks committing secrets to Git history.`,
      messageZh: `${filesList} 中存在非占位符密钥值，但 .gitignore 未配置忽略 .env，随时可能被误提交至 Git 仓库历史！`,
      file: configResult.gitignoreStatus.exposedSecretFiles[0],
      line: 1,
      suggestion: 'Add `.env` and `.env*.local` to `.gitignore` immediately.',
      suggestionZh: '请立即在 `.gitignore` 中添加 `.env` 与 `.env*.local`。',
    });
  }

  // Build Matrix Rows & detect Typos, Missing in Example/Deploy/Turbo, and Zombies
  const matrix: VariableMatrixRow[] = [];
  const missingTurboVars: string[] = [];
  const typoTargetVars = new Map<string, string>();

  const sortedVars = Array.from(allVarNames).sort();

  // Pre-compute typo matches first so we don't flag the target config var as a pure zombie if paired
  const typoMap = new Map<
    string,
    { target: string; distance: number; definedIn: string }
  >();
  for (const name of sortedVars) {
    const refs = codeRefsByVar.get(name) ?? [];
    const surfaces = configByVar.get(name) ?? emptySurfaces();
    const inAnyConfig = Object.values(surfaces).some((arr) => arr.length > 0);
    if (refs.length > 0 && !inAnyConfig) {
      const candidate = findTypoCandidate(name, definedInConfigMap);
      if (candidate) {
        typoMap.set(name, candidate);
        typoTargetVars.set(candidate.target, name);
      }
    }
  }

  for (const name of sortedVars) {
    const codeRefs = codeRefsByVar.get(name) ?? [];
    const surfaces = configByVar.get(name) ?? emptySurfaces();
    const isPub = isPublicEnvName(name);
    const isSys = isSystemBuiltinEnv(name);
    const sensitive = isSensitiveVarName(name);
    const hasFallback =
      codeRefs.length > 0 && codeRefs.every((r) => r.hasFallback);
    const fallbackValue = codeRefs.find((r) => r.fallbackValue !== undefined)?.fallbackValue;
    const reachedByClient =
      leakedVars.has(name) ||
      codeRefs.some((r) => clientReachableFiles.has(r.file));

    const inAnyConfig = Object.values(surfaces).some((arr) => arr.length > 0);
    const inExample = surfaces['dotenv-example'].length > 0;
    const inDeploy =
      surfaces.docker.length > 0 ||
      surfaces['github-actions'].length > 0 ||
      surfaces.cloud.length > 0;
    const inTurbo = surfaces.turborepo.length > 0;

    const typoCandidate = typoMap.get(name);
    let status: VariableMatrixRow['status'] = 'healthy';

    if (leakedVars.has(name)) {
      status = 'leak';
    } else if (typoCandidate) {
      status = 'typo';
      const firstRef = codeRefs[0]!;
      issues.push({
        id: nextIssueId(),
        code: 'SUSPECTED_TYPO',
        severity: 'critical',
        envName: name,
        relatedVar: typoCandidate.target,
        title: `Suspected typo "${name}" in code (did you mean "${typoCandidate.target}"?)`,
        titleZh: `代码中疑似拼写错误 "${name}"（你是不是想写 "${typoCandidate.target}"？）`,
        message: `"${name}" is read at ${firstRef.file}:${firstRef.line} with no matching config entry, while "${typoCandidate.target}" (edit distance ${typoCandidate.distance}) is defined in ${typoCandidate.definedIn}.`,
        messageZh: `"${name}" 在 ${firstRef.file}:${firstRef.line} 被读取但未在任何配置中定义，而高度相似的 "${typoCandidate.target}" 已在 ${typoCandidate.definedIn} 中定义。`,
        file: firstRef.file,
        line: firstRef.line,
        suggestion: `Rename "${name}" to "${typoCandidate.target}" in ${firstRef.file}:${firstRef.line}.`,
        suggestionZh: `请检查并将 ${firstRef.file}:${firstRef.line} 中的 "${name}" 修正为 "${typoCandidate.target}"。`,
      });
    } else if (codeRefs.length === 0 && inAnyConfig) {
      if (typoTargetVars.has(name)) {
        status = 'drift';
      } else {
        status = 'zombie';
        const firstEntry = Object.values(surfaces).flat()[0]!;
        issues.push({
          id: nextIssueId(),
          code: 'ZOMBIE_VARIABLE',
          severity: 'info',
          envName: name,
          title: `Zombie variable "${name}" defined in config but unused in code`,
          titleZh: `僵尸变量 "${name}" 在配置文件中存在，但全库代码 0 次引用`,
          message: `Defined in ${firstEntry.file}:${firstEntry.line}, with zero references across ${fileNodes.length} scanned code files.`,
          messageZh: `定义于 ${firstEntry.file}:${firstEntry.line}，但在扫描的 ${fileNodes.length} 个源码文件中没有任何引用。`,
          file: firstEntry.file,
          line: firstEntry.line,
          suggestion: `Remove stale "${name}" from ${firstEntry.file} if no longer needed by external tooling.`,
          suggestionZh: `若确认无外部脚本依赖，建议从 ${firstEntry.file} 中清理废弃的 "${name}"。`,
        });
      }
    } else if (codeRefs.length > 0 && !isSys) {
      let hasDrift = false;
      const firstRef = codeRefs[0]!;

      if (hasExampleSurface && !inExample) {
        hasDrift = true;
        issues.push({
          id: nextIssueId(),
          code: 'MISSING_IN_EXAMPLE',
          severity: 'warning',
          envName: name,
          title: `"${name}" is used in code but undocumented in .env.example`,
          titleZh: `"${name}" 在代码中使用，但漏写进了 .env.example`,
          message: `Referenced in ${firstRef.file}:${firstRef.line}, missing from .env.example template.`,
          messageZh: `在 ${firstRef.file}:${firstRef.line} 中被使用，但未记录到 .env.example 模板，新成员拉代码跑不起来。`,
          file: firstRef.file,
          line: firstRef.line,
          suggestion: `Add "${name}=" to .env.example (or run \`npx env-gaze --write-example\`).`,
          suggestionZh: `将 "${name}=" 补充进 .env.example（或直接运行 \`npx env-gaze --write-example\` 自动生成）。`,
        });
      }

      if (hasDeploySurface && !inDeploy && !hasFallback) {
        hasDrift = true;
        issues.push({
          id: nextIssueId(),
          code: 'MISSING_IN_DEPLOY',
          severity: 'warning',
          envName: name,
          title: `"${name}" has no fallback and is missing from Docker / CI / Cloud configs`,
          titleZh: `"${name}" 无默认值兜底，且在 Docker / CI / 部署配置中漏配`,
          message: `Required at ${firstRef.file}:${firstRef.line} without fallback, but absent from Docker, GitHub Actions, and Cloud deployment manifests.`,
          messageZh: `${firstRef.file}:${firstRef.line} 强依赖该变量且无默认值兜底，但在 Docker / GitHub Actions / 云端配置中均未注入，上线极易崩溃。`,
          file: firstRef.file,
          line: firstRef.line,
          suggestion: `Inject "${name}" into your deployment workflow / docker-compose environment block.`,
          suggestionZh: `请将 "${name}" 注入到 docker-compose 或 GitHub Actions 部署环境变量中。`,
        });
      }

      if (hasTurboSurface && !inTurbo) {
        hasDrift = true;
        missingTurboVars.push(name);
        issues.push({
          id: nextIssueId(),
          code: 'MISSING_IN_TURBO',
          severity: 'warning',
          envName: name,
          title: `"${name}" is omitted from turbo.json (Turborepo cache / strict env hazard)`,
          titleZh: `"${name}" 未声明在 turbo.json 中（会导致 Turborepo 缓存污染或严格模式下读不到值）`,
          message: `Read in ${firstRef.file}:${firstRef.line}, but not listed in turbo.json "env" or "globalEnv". Turborepo strict mode strips undeclared env vars and ignores changes in cache hashes!`,
          messageZh: `在 ${firstRef.file}:${firstRef.line} 中读取，但未列入 turbo.json 的 env/globalEnv。Turborepo 严格模式会过滤未声明变量，且改环境变量不会触发缓存失效！`,
          file: 'turbo.json',
          line: 1,
          suggestion: `Add "${name}" to "globalEnv" or the relevant task's "env" array in turbo.json.`,
          suggestionZh: `请将 "${name}" 加入 turbo.json 的 "globalEnv" 或对应构建任务的 "env" 列表中。`,
        });
      }

      if (!hasExampleSurface && !inAnyConfig && !hasFallback) {
        hasDrift = true;
        issues.push({
          id: nextIssueId(),
          code: 'MISSING_IN_EXAMPLE',
          severity: 'warning',
          envName: name,
          title: `"${name}" is required in code without any .env or .env.example file`,
          titleZh: `"${name}" 在代码中被强依赖，但项目没有任何对应的环境配置模板`,
          message: `Read in ${firstRef.file}:${firstRef.line} without fallback or configuration template.`,
          messageZh: `在 ${firstRef.file}:${firstRef.line} 中读取且无默认值，建议生成 .env.example。`,
          file: firstRef.file,
          line: firstRef.line,
          suggestion: 'Run `npx env-gaze --write-example` to generate a documented .env.example.',
          suggestionZh: '运行 `npx env-gaze --write-example` 一键生成完整的 .env.example。',
        });
      }

      if (hasDrift) {
        status = 'drift';
      }
    }

    matrix.push({
      name,
      category: categorizeVariable(name, isPub),
      isPublicPrefix: isPub,
      isSystemBuiltin: isSys,
      looksSensitive: sensitive,
      hasFallbackInCode: hasFallback,
      fallbackValue,
      codeRefs,
      reachedByClient,
      surfaces,
      status,
      typoCandidate,
      typoTargetOf: typoTargetVars.get(name),
    });
  }

  // Sort issues: critical -> warning -> info
  const sevWeight: Record<DiagnosticIssue['severity'], number> = {
    critical: 0,
    warning: 1,
    info: 2,
  };
  issues.sort((a, b) => sevWeight[a.severity] - sevWeight[b.severity]);

  // Sort matrix: leak -> typo -> drift -> zombie -> healthy
  const rowWeight: Record<VariableMatrixRow['status'], number> = {
    leak: 0,
    typo: 1,
    drift: 2,
    zombie: 3,
    healthy: 4,
  };
  matrix.sort(
    (a, b) => rowWeight[a.status] - rowWeight[b.status] || a.name.localeCompare(b.name)
  );

  const criticalCount = issues.filter((i) => i.severity === 'critical').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  const infoCount = issues.filter((i) => i.severity === 'info').length;

  // Weighted health score deduction
  const deduction =
    leaks.length * 22 +
    (criticalCount - leaks.length) * 16 +
    Math.min(warningCount * 5, 35) +
    Math.min(infoCount * 2, 10);
  const healthScore = Math.max(0, Math.min(100, 100 - deduction));

  const durationMs = Math.max(1, Math.round(performance.now() - startTime));

  return {
    projectName: options.projectName ?? inferProjectName(normalizedFiles),
    scannedAt: new Date().toISOString(),
    durationMs,
    stats: {
      filesScanned: fileNodes.length,
      configFilesScanned: configResult.configFilesCount,
      totalEnvVars: matrix.length,
      leakCount: leaks.length,
      criticalCount,
      warningCount,
      infoCount,
      activeSurfaces: configResult.activeSurfaces,
    },
    healthScore,
    grade: scoreToGrade(healthScore),
    gitignoreStatus: configResult.gitignoreStatus,
    files: fileNodes,
    leaks,
    matrix,
    issues,
    generated: {
      dotenvExample: generateDotEnvExample(matrix),
      zodSchema: generateZodEnvSchema(matrix),
      t3EnvSchema: generateT3EnvSchema(matrix),
      turboPatch: generateTurboEnvPatch(missingTurboVars),
    },
  };
}

function inferProjectName(files: VirtualFile[]): string {
  const pkg = files.find((f) => f.path === 'package.json');
  if (pkg) {
    try {
      const parsed = JSON.parse(pkg.content) as { name?: string };
      if (parsed.name) return parsed.name;
    } catch {
      // ignore
    }
  }
  return 'workspace';
}
