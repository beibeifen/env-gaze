import { isCodeFilePath, normalizePosixPath } from '../core/code-analyzer.js';
import { classifySecretValue } from '../core/config-parsers.js';
import {
  formatReportAsMarkdown,
  formatReportAsSarif,
} from '../core/formatters.js';
import { DEMO_PRESETS } from '../core/presets.js';
import type {
  ConfigSurfaceKind,
  DiagnosticIssue,
  SecretLeakPath,
  VariableMatrixRow,
  VirtualFile,
  GazeReport,
} from '../core/types.js';
import { analyzeWorkspace } from '../core/gaze-engine.js';
import {
  type EyeballHoverInfo,
  type HorrorStageController,
  mountEldritchHorrorStage,
} from './eldritch-canvas.js';

interface BootstrapPayload {
  mode: 'cli-live' | 'static-export';
  projectName: string;
  files: VirtualFile[];
  initialReport: GazeReport;
}

declare global {
  interface Window {
    __ENV_GAZE_BOOTSTRAP__?: BootstrapPayload;
  }
}

type GrimoireTab = 'source' | 'matrix' | 'export';
type ExportFormat = 'example' | 'zod' | 't3' | 'markdown' | 'sarif';

interface AppState {
  lang: 'en' | 'zh';
  soundEnabled: boolean;
  mode: 'playground' | 'cli-live' | 'static-export';
  activePresetId: string | null;
  projectName: string;
  files: VirtualFile[];
  report: GazeReport;
  chronicleLine: string;
  grimoireOpen: boolean;
  grimoireTab: GrimoireTab;
  activeFile: string;
  exportFormat: ExportFormat;
}

function cloneFiles(files: VirtualFile[]): VirtualFile[] {
  return files.map((f) => ({ path: f.path, content: f.content }));
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function shouldKeepBrowserFile(relPath: string): boolean {
  if (
    /(?:^|\/)(?:node_modules|\.git|\.next|\.nuxt|dist|build|out|coverage|\.turbo|\.venv|__pycache__)\//.test(
      relPath
    )
  ) {
    return false;
  }
  const base = relPath.split('/').pop() ?? relPath;
  if (isCodeFilePath(relPath)) return true;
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
  if (/^\.github\/workflows\/.+\.ya?ml$/i.test(relPath)) return true;
  return false;
}

function redactBrowserEnvFile(file: VirtualFile): VirtualFile {
  const base = file.path.split('/').pop() ?? file.path;
  const isExample = /^\.env\.(?:example|sample|template|defaults|dist)$/i.test(base);
  if (isExample || !/^\.env(?:\.[A-Za-z0-9_-]+)?$/.test(base)) return file;

  const lines = file.content.split(/\r?\n/).map((line) => {
    const m = line.match(/^(\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*)(.*)$/);
    if (!m) return line;
    const rawVal = m[3]!.trim().replace(/^['"]|['"]$/g, '');
    const meta = classifySecretValue(m[2]!, rawVal);
    if (meta.isPlaceholder || !meta.hasValue) return line;
    return `${m[1]!}"${meta.maskedPreview} [REDACTED]"`;
  });
  return { path: file.path, content: lines.join('\n') };
}

function patchVariableIntoSurface(
  files: VirtualFile[],
  varName: string,
  surface: ConfigSurfaceKind
): boolean {
  if (surface === 'dotenv-example' || surface === 'dotenv') {
    const targetName = surface === 'dotenv-example' ? '.env.example' : '.env';
    const existing = files.find((f) =>
      surface === 'dotenv-example'
        ? /^\.env\.(?:example|sample|template)$/i.test(f.path.split('/').pop() ?? '')
        : f.path === '.env'
    );
    const placeholder =
      varName.startsWith('NEXT_PUBLIC_') || varName.startsWith('VITE_')
        ? 'http://localhost:3000'
        : `your_${varName.toLowerCase()}_here`;
    if (existing) {
      if (!new RegExp(`^\\s*${varName}\\s*=`, 'm').test(existing.content)) {
        existing.content = `${existing.content.trimEnd()}\n${varName}=${placeholder}\n`;
      }
    } else {
      files.push({ path: targetName, content: `${varName}=${placeholder}\n` });
    }
    return true;
  }

  if (surface === 'docker') {
    const compose = files.find((f) =>
      /^(?:docker-compose|compose).*\.ya?ml$/i.test(f.path.split('/').pop() ?? '')
    );
    if (compose) {
      if (compose.content.includes('environment:')) {
        compose.content = compose.content.replace(
          /(environment:\s*\r?\n)(\s*-\s*|\s+[A-Za-z_])/,
          (_, head: string, indentSample: string) => {
            const spaces = indentSample.match(/^\s*/)?.[0] ?? '      ';
            return indentSample.trimStart().startsWith('-')
              ? `${head}${spaces}- ${varName}=\${${varName}}\n${indentSample}`
              : `${head}${spaces}${varName}: \${${varName}}\n${indentSample}`;
          }
        );
      } else {
        compose.content = `${compose.content.trimEnd()}\n    environment:\n      - ${varName}=\${${varName}}\n`;
      }
      return true;
    }
  }

  if (surface === 'github-actions') {
    const wf = files.find((f) => /^\.github\/workflows\/.+\.ya?ml$/i.test(f.path));
    if (wf) {
      const expr =
        varName.startsWith('NEXT_PUBLIC_') || varName.startsWith('VITE_')
          ? `\${{ vars.${varName} }}`
          : `\${{ secrets.${varName} }}`;
      if (/^\s*env:\s*$/m.test(wf.content)) {
        wf.content = wf.content.replace(
          /^(\s*)env:\s*\r?\n/m,
          (m, indent: string) => `${m}${indent}  ${varName}: ${expr}\n`
        );
      } else {
        wf.content = `${wf.content.trimEnd()}\n    env:\n      ${varName}: ${expr}\n`;
      }
      return true;
    }
  }

  if (surface === 'turborepo') {
    const turbo = files.find((f) => f.path.endsWith('turbo.json'));
    if (turbo) {
      try {
        const clean = turbo.content.replace(/,\s*([}\]])/g, '$1');
        const parsed = JSON.parse(clean) as { globalEnv?: string[] };
        const set = new Set(parsed.globalEnv ?? []);
        set.add(varName);
        parsed.globalEnv = Array.from(set);
        turbo.content = `${JSON.stringify(parsed, null, 2)}\n`;
        return true;
      } catch {
        // ignore
      }
    }
  }

  return false;
}

function refactorCodeForDestroyedLeak(
  files: VirtualFile[],
  leak: SecretLeakPath
): string {
  if (leak.kind === 'public-prefix-secret') {
    const safeName = leak.envName
      .replace(/_SECRET_KEY$/i, '_PUBLISHABLE_KEY')
      .replace(/_PRIVATE_KEY$/i, '_PUBLIC_KEY')
      .replace(/_SECRET$/i, '_PUBLIC_ID');
    const finalName =
      safeName === leak.envName ? `${leak.envName}_PUBLIC` : safeName;
    for (const f of files) {
      if (f.content.includes(leak.envName)) {
        f.content = f.content.split(leak.envName).join(finalName);
      }
    }
    patchVariableIntoSurface(files, finalName, 'dotenv-example');
    patchVariableIntoSurface(files, finalName, 'docker');
    patchVariableIntoSurface(files, finalName, 'github-actions');
    return leak.clientEntryFile;
  }

  if (leak.kind === 'direct-client-access') {
    const clientFile = files.find((f) => f.path === leak.clientEntryFile);
    if (clientFile) {
      const pub = `NEXT_PUBLIC_${leak.envName}`;
      clientFile.content = clientFile.content.split(leak.envName).join(pub);
      patchVariableIntoSurface(files, pub, 'dotenv-example');
      patchVariableIntoSurface(files, pub, 'docker');
      patchVariableIntoSurface(files, pub, 'github-actions');
    }
    return leak.clientEntryFile;
  }

  const bridge = files.find((f) => f.path === 'src/utils/prompt-formatter.ts');
  const openaiFile = files.find((f) => f.path === 'src/lib/openai.ts');
  if (
    bridge &&
    openaiFile &&
    leak.secretSourceFile === 'src/lib/openai.ts' &&
    bridge.content.includes("from '@/lib/openai'")
  ) {
    if (!files.some((f) => f.path === 'src/utils/pricing-math.ts')) {
      files.push({
        path: 'src/utils/pricing-math.ts',
        content: `export type AiModelId = 'gpt-4.1' | 'claude-4-sonnet';\n\nexport function estimatePromptCost(tokens: number, model: AiModelId): number {\n  return model === 'gpt-4.1' ? tokens * 0.00001 : tokens * 0.000015;\n}\n`,
      });
    }
    bridge.content = `import { estimatePromptCost, type AiModelId } from '@/utils/pricing-math';\n\nexport function formatTokenBadge(tokens: number, model: AiModelId): string {\n  const usd = estimatePromptCost(tokens, model);\n  return \`\${tokens} tok (~$\${usd.toFixed(4)})\`;\n}\n`;
    if (!openaiFile.content.includes("'server-only'")) {
      openaiFile.content = `import 'server-only';\n${openaiFile.content}`;
    }
    return bridge.path;
  }

  const secretFile = files.find((f) => f.path === leak.secretSourceFile);
  if (secretFile && !secretFile.content.includes("'server-only'")) {
    secretFile.content = `import 'server-only';\n${secretFile.content}`;
  }
  if (leak.chain.length >= 2) {
    const importerHop = leak.chain[leak.chain.length - 2]!;
    const importerFile = files.find((f) => f.path === importerHop.file);
    if (importerFile) {
      importerFile.content = importerFile.content.replace(
        /\bimport\s+(?!type\b)(\{[^}]+\}|\*\s+as\s+\w+|\w+)\s+from\b/g,
        'import type $1 from'
      );
      return importerFile.path;
    }
  }
  return leak.secretSourceFile;
}

function fixAllIssuesForDestroyedEye(
  files: VirtualFile[],
  issue: DiagnosticIssue,
  report: GazeReport
): string {
  const matching = report.issues.filter((i) => i.envName === issue.envName);
  let touchedFile = issue.file ?? '.env.example';

  for (const iss of matching) {
    if (iss.code === 'ZOMBIE_VARIABLE') {
      const lineRe = new RegExp(`^.*\\b${iss.envName}\\b.*(?:\\r?\\n|$)`, 'gm');
      for (const f of files) {
        if (!isCodeFilePath(f.path) && f.content.includes(iss.envName)) {
          f.content = f.content.replace(lineRe, '');
          touchedFile = f.path;
        }
      }
    } else if (iss.code === 'SUSPECTED_TYPO' && iss.relatedVar && iss.file) {
      const tf = files.find((f) => f.path === iss.file);
      if (tf) {
        tf.content = tf.content.split(iss.envName).join(iss.relatedVar);
        touchedFile = tf.path;
      }
    } else if (iss.code === 'UNIGNORED_ENV_SECRET') {
      const gi = files.find((f) => f.path === '.gitignore');
      if (gi) gi.content = `${gi.content.trimEnd()}\n.env\n.env*.local\n`;
      else files.push({ path: '.gitignore', content: 'node_modules/\n.env\n.env*.local\n' });
      touchedFile = '.gitignore';
    } else if (iss.code === 'MISSING_IN_EXAMPLE') {
      patchVariableIntoSurface(files, iss.envName, 'dotenv-example');
      touchedFile = '.env.example';
    } else if (iss.code === 'MISSING_IN_TURBO') {
      patchVariableIntoSurface(files, iss.envName, 'turborepo');
      touchedFile = 'turbo.json';
    } else if (iss.code === 'MISSING_IN_DEPLOY') {
      patchVariableIntoSurface(files, iss.envName, 'docker');
      patchVariableIntoSurface(files, iss.envName, 'github-actions');
      touchedFile = 'docker-compose.yml';
    }
  }

  return touchedFile;
}

function initApp(): void {
  const root = document.getElementById('app');
  if (!root) return;

  const bootstrap = window.__ENV_GAZE_BOOTSTRAP__;
  const preferZh =
    typeof navigator !== 'undefined' &&
    navigator.language.toLowerCase().startsWith('zh');

  // Start on Clean Reference OR Buggy Outbreak?
  // Starting on Preset 0 (`nextjs-ai-saas`) gives 0.8s of deceptive calm lighthouse painting,
  // and THEN VIOLENTLY ERUPTS with writhing crimson flesh & staring eyeballs pressed flat against the glass!
  const defaultPreset = DEMO_PRESETS[0]!;
  const initialFiles = bootstrap
    ? cloneFiles(bootstrap.files)
    : cloneFiles(defaultPreset.files);
  const initialProjectName = bootstrap
    ? bootstrap.projectName
    : 'acme-ai-copilot';
  const initialReport = bootstrap
    ? bootstrap.initialReport
    : analyzeWorkspace(initialFiles, { projectName: initialProjectName });

  const state: AppState = {
    lang: preferZh ? 'zh' : 'en',
    soundEnabled: true,
    mode: bootstrap ? bootstrap.mode : 'playground',
    activePresetId: bootstrap ? null : defaultPreset.id,
    projectName: initialReport.projectName,
    files: initialFiles,
    report: initialReport,
    chronicleLine: '',
    grimoireOpen: false,
    grimoireTab: 'source',
    activeFile:
      initialReport.leaks[0]?.clientEntryFile ??
      initialFiles.find((f) => isCodeFilePath(f.path))?.path ??
      initialFiles[0]?.path ??
      '',
    exportFormat: 'example',
  };

  let stageCtrl: HorrorStageController | null = null;
  let editorDebounce: number | undefined;

  root.innerHTML = `
    <div class="painting-stage">
      <canvas id="flesh-webgl-canvas"></canvas>
      <canvas id="eldritch-foreground-canvas"></canvas>
    </div>

    <nav class="subtle-corner-controls" id="top-whisper-nav"></nav>
    <div class="museum-placard" id="museum-placard"></div>

    <button class="astrolabe-seal-trigger" id="btn-open-grimoire">
      <span class="astrolabe-seal-label" id="astrolabe-seal-label"></span>
      <div class="astrolabe-disc">
        <img src="./assets/eldritch-astrolabe.jpg" alt="Astrolabe Grimoire Seal" />
      </div>
    </button>

    <div class="painting-whisper hidden" id="painting-whisper"></div>
    <aside class="grimoire-drawer" id="grimoire-drawer"></aside>
  `;

  const webglCanvas = document.getElementById(
    'flesh-webgl-canvas'
  ) as HTMLCanvasElement;
  const fgCanvas = document.getElementById(
    'eldritch-foreground-canvas'
  ) as HTMLCanvasElement;
  const whisperEl = document.getElementById('painting-whisper')!;

  function updateWhisperPopup(w: EyeballHoverInfo | null) {
    if (!w) {
      whisperEl.classList.add('hidden');
      return;
    }
    whisperEl.innerHTML = `
      <div class="whisper-title">${escapeHtml(w.title)}</div>
      <div class="whisper-detail">${escapeHtml(w.detail)}</div>
      <div class="whisper-hint">${escapeHtml(w.hint)}</div>
    `;
    whisperEl.classList.remove('hidden');
    const left = Math.min(window.innerWidth - 390, Math.max(16, w.screenX + 20));
    const top = Math.min(window.innerHeight - 130, Math.max(16, w.screenY + 20));
    whisperEl.style.left = `${left}px`;
    whisperEl.style.top = `${top}px`;
  }

  function recomputeAndSyncStage(chronicle?: string, forceOutbreak = false) {
    state.report = analyzeWorkspace(state.files, {
      projectName: state.projectName,
    });
    if (chronicle !== undefined) {
      state.chronicleLine = chronicle;
    }
    stageCtrl?.updateReport(state.report, state.lang, forceOutbreak);
    renderOverlayChrome();
  }

  stageCtrl = mountEldritchHorrorStage(
    webglCanvas,
    fgCanvas,
    state.report,
    state.lang,
    {
      onHoverEye: updateWhisperPopup,
      onDestroyLeak: (leak) => {
        const modifiedFile = refactorCodeForDestroyedLeak(state.files, leak);
        state.activeFile = modifiedFile;
        const msg =
          state.lang === 'zh'
            ? `已刺瞎并斩断 ${leak.envName} ── 真实源码 ${modifiedFile} 已解耦并施加 server-only 封印`
            : `Gouged out ${leak.envName} breach — refactored ${modifiedFile} & sealed server boundary`;
        recomputeAndSyncStage(msg, false);
      },
      onDestroyIssue: (issue) => {
        const touched = fixAllIssuesForDestroyedEye(
          state.files,
          issue,
          state.report
        );
        state.activeFile = touched;
        const msg =
          state.lang === 'zh'
            ? `已碾碎异变眼球 ${issue.envName} ── 配置文件 ${touched} 已自动修复对齐`
            : `Crushed ${issue.envName} — patched ${touched}`;
        recomputeAndSyncStage(msg, false);
      },
      onInspectFile: (filePath) => {
        if (state.files.some((f) => f.path === filePath)) {
          state.activeFile = filePath;
          state.grimoireTab = 'source';
          state.grimoireOpen = true;
          renderOverlayChrome();
        }
      },
    }
  );

  async function handleLocalFolder(fileList: FileList) {
    const loaded: VirtualFile[] = [];
    let rootName = 'local-project';
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i]!;
      const rawRel = normalizePosixPath(
        (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
      );
      const slash = rawRel.indexOf('/');
      if (slash > 0) rootName = rawRel.slice(0, slash);
      const rel = slash > 0 ? rawRel.slice(slash + 1) : rawRel;
      if (!shouldKeepBrowserFile(rel) || f.size > 512 * 1024) continue;
      const text = await f.text();
      if (text.includes('\0')) continue;
      loaded.push(redactBrowserEnvFile({ path: rel, content: text }));
    }
    if (loaded.length === 0) return;
    loaded.sort((a, b) => a.path.localeCompare(b.path));
    state.activePresetId = null;
    state.projectName = rootName;
    state.files = loaded;
    state.activeFile = loaded[0]!.path;
    recomputeAndSyncStage(
      state.lang === 'zh'
        ? `已将本地项目 ${rootName}（${loaded.length} 份源码）献祭入画`
        : `Loaded local repository ${rootName} (${loaded.length} files)`,
      true
    );
  }

  async function scanGitHubRepo(repoInput: string) {
    const cleaned = repoInput
      .trim()
      .replace(/^https?:\/\/github\.com\//i, '')
      .replace(/\/tree\/[^/]+\//i, '/')
      .replace(/\/+$/, '');
    const parts = cleaned.split('/');
    if (parts.length < 2) return;
    const owner = parts[0]!;
    const repo = parts[1]!;
    const subDir = parts.length > 2 ? `${parts.slice(2).join('/')}/` : '';
    const displayTarget = subDir
      ? `${owner}/${repo}/${subDir.slice(0, -1)}`
      : `${owner}/${repo}`;

    state.chronicleLine =
      state.lang === 'zh'
        ? `正在召唤 ${displayTarget} 远端代码...`
        : `Summoning ${displayTarget} from GitHub...`;
    renderOverlayChrome();

    try {
      const metaRes = await fetch(`https://api.github.com/repos/${owner}/${repo}`);
      if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status}`);
      const meta = (await metaRes.json()) as { default_branch?: string };
      const branch = meta.default_branch ?? 'main';

      const treeRes = await fetch(
        `https://api.github.com/repos/${owner}/${repo}/git/trees/${branch}?recursive=1`
      );
      if (!treeRes.ok) throw new Error(`Tree ${treeRes.status}`);
      const treeData = (await treeRes.json()) as {
        tree?: Array<{ path: string; type: string; size?: number }>;
      };

      const candidates = (treeData.tree ?? [])
        .filter((x) => {
          if (x.type !== 'blob' || (x.size ?? 0) >= 180 * 1024) return false;
          if (subDir && !x.path.startsWith(subDir)) return false;
          const relPath = subDir ? x.path.slice(subDir.length) : x.path;
          return shouldKeepBrowserFile(relPath);
        })
        .slice(0, 65);

      const fetched = await Promise.all(
        candidates.map(async (item): Promise<VirtualFile | null> => {
          try {
            const r = await fetch(
              `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/${item.path}`
            );
            if (!r.ok) return null;
            const relPath = subDir ? item.path.slice(subDir.length) : item.path;
            return { path: relPath, content: await r.text() };
          } catch {
            return null;
          }
        })
      );

      const valid = fetched.filter((x): x is VirtualFile => x !== null);
      if (valid.length === 0) return;
      state.activePresetId = null;
      state.projectName = displayTarget;
      state.files = valid;
      state.activeFile = valid[0]!.path;
      recomputeAndSyncStage(
        state.lang === 'zh'
          ? `已将公开仓库 ${displayTarget} 映射入画`
          : `Incarnated ${displayTarget}`,
        true
      );
    } catch (err) {
      state.chronicleLine = `GitHub Error: ${err instanceof Error ? err.message : String(err)}`;
      renderOverlayChrome();
    }
  }

  function loadPreset(id: string) {
    const p = DEMO_PRESETS.find((x) => x.id === id);
    if (!p) return;
    state.activePresetId = p.id;
    state.projectName = p.id;
    state.files = cloneFiles(p.files);
    state.activeFile =
      state.files.find((f) => isCodeFilePath(f.path))?.path ??
      state.files[0]?.path ??
      '';
    recomputeAndSyncStage('', true);
  }

  function getExportPayload(): { filename: string; content: string } {
    const r = state.report;
    switch (state.exportFormat) {
      case 'example':
        return { filename: '.env.example', content: r.generated.dotenvExample };
      case 'zod':
        return { filename: 'src/env.ts', content: r.generated.zodSchema };
      case 't3':
        return { filename: 'src/env.ts', content: r.generated.t3EnvSchema };
      case 'markdown':
        return { filename: 'env-gaze.md', content: formatReportAsMarkdown(r) };
      case 'sarif':
        return { filename: 'env-gaze.sarif', content: formatReportAsSarif(r) };
    }
  }

  function renderOverlayChrome() {
    const isZh = state.lang === 'zh';
    const r = state.report;

    const topNav = document.getElementById('top-whisper-nav')!;
    topNav.innerHTML = `
      <label class="whisper-link" style="cursor:pointer;">
        ${isZh ? '献祭本地项目' : 'Load Local Folder'}
        <input type="file" id="top-dir-input" webkitdirectory directory multiple class="hidden" />
      </label>
      <button class="whisper-link" id="btn-top-outbreak">${
        isZh ? '重现血肉爆发' : 'Trigger Outbreak'
      }</button>
      <button class="whisper-link" id="btn-top-sound">${
        state.soundEnabled
          ? isZh
            ? '嘶吼声效：开'
            : 'Audio: ON'
          : isZh
            ? '嘶吼声效：静'
            : 'Audio: OFF'
      }</button>
      <button class="whisper-link" id="btn-top-lang">${isZh ? 'English' : '简体中文'}</button>
    `;

    const otherVarsCount = new Set(
      r.issues
        .filter(
          (i) =>
            i.code !== 'CLIENT_SECRET_LEAK' &&
            i.code !== 'PUBLIC_PREFIX_SECRET' &&
            i.code !== 'SERVER_ONLY_VIOLATION'
        )
        .map((i) => i.envName)
    ).size;

    let stateLine: string;
    if (r.leaks.length === 0 && otherVarsCount === 0) {
      stateLine = isZh
        ? `血肉已彻底退散 · 画卷回归宁静（全库 ${r.stats.totalEnvVars} 项环境变量严密封印 · 100 / A+）`
        : `The flesh has retreated · All ${r.stats.totalEnvVars} variables safely sealed (100 / A+)`;
    } else {
      stateLine = isZh
        ? `检测到 ${r.leaks.length} 处前端私钥泄漏与 ${otherVarsCount} 处配置畸变 ── 按住鼠标挥刀划碎紧贴屏幕的凝视眼球以强行驱魔修复真实源码`
        : `${r.leaks.length} client secret breach(es) & ${otherVarsCount} config anomalies — Slash or gouge the staring eyeballs to refactor real code`;
    }

    const placard = document.getElementById('museum-placard')!;
    placard.innerHTML = `
      <div class="placard-title">ENV-GAZE &nbsp;·&nbsp; ${escapeHtml(r.projectName)}</div>
      <div class="placard-state">${escapeHtml(stateLine)}</div>
      ${
        state.chronicleLine
          ? `<div class="placard-chronicle">「${escapeHtml(state.chronicleLine)}」</div>`
          : ''
      }
    `;

    const sealLabel = document.getElementById('astrolabe-seal-label')!;
    sealLabel.textContent = state.grimoireOpen
      ? isZh
        ? '合上真本手札'
        : 'Close Grimoire'
      : isZh
        ? '开启真本手札 · 源码与配置'
        : 'Open Code Grimoire';

    const drawer = document.getElementById('grimoire-drawer')!;
    drawer.classList.toggle('open', state.grimoireOpen);

    if (state.grimoireOpen) {
      const leakFiles = new Set(
        r.leaks.flatMap((l) => l.chain.map((h) => h.file))
      );
      const activeFileObj =
        state.files.find((f) => f.path === state.activeFile) ?? state.files[0];

      const surfaces: ConfigSurfaceKind[] =
        r.stats.activeSurfaces.length > 0
          ? r.stats.activeSurfaces
          : ['dotenv', 'dotenv-example', 'docker', 'github-actions'];

      const surfNames: Record<ConfigSurfaceKind, string> = isZh
        ? {
            dotenv: '.env',
            'dotenv-example': '.example',
            docker: 'Docker',
            'github-actions': 'CI',
            turborepo: 'Turbo',
            cloud: '云端',
          }
        : {
            dotenv: '.env',
            'dotenv-example': '.example',
            docker: 'Docker',
            'github-actions': 'CI',
            turborepo: 'Turbo',
            cloud: 'Cloud',
          };

      const renderMatrixCell = (
        row: VariableMatrixRow,
        s: ConfigSurfaceKind
      ): string => {
        if (row.surfaces[s].length > 0) {
          return `<span class="seal-tag seal-verdigris">${isZh ? '已配' : 'set'}</span>`;
        }
        if (row.codeRefs.length === 0 || row.status === 'typo') {
          return `<span style="color:var(--parchment-muted);">·</span>`;
        }
        if (row.hasFallbackInCode && s !== 'dotenv-example') {
          return `<span style="color:var(--parchment-dim);">${isZh ? '默认兜底' : 'default'}</span>`;
        }
        return `<button class="seal-tag seal-ochre" style="cursor:pointer;" data-gpatch-var="${escapeHtml(row.name)}" data-gpatch-surf="${s}">${isZh ? '+ 补齐' : '+ patch'}</button>`;
      };

      const exp = getExportPayload();

      drawer.innerHTML = `
        <div class="grimoire-header">
          <div>
            <div class="grimoire-title">${isZh ? '密斯卡托尼克真本手札' : 'MISKATONIC CODE GRIMOIRE'}</div>
            <div style="font-family:var(--font-mono);font-size:11px;color:var(--parchment-dim);margin-top:2px;">
              ${escapeHtml(r.projectName)} · ${r.stats.filesScanned} ${isZh ? '份源码' : 'files'} · ${isZh ? '完整度' : 'Integrity'} ${r.healthScore}/100 (${r.grade})
            </div>
          </div>
          <button class="brass-btn" id="btn-close-grimoire">✕ ${isZh ? '收起' : 'Close'}</button>
        </div>

        <div class="grimoire-toolbar">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            ${DEMO_PRESETS.map(
              (p, idx) =>
                `<button class="brass-btn ${state.activePresetId === p.id ? 'active' : ''}" data-gpreset="${p.id}">
                  ${isZh ? ['标本一：血肉爆发 (3处泄漏)', '标本二：Turbo 裸奔', '标本三：纯净画卷 (100/A+)'][idx] : ['Case I: Outbreak', 'Case II: Turbo', 'Case III: Pure (100/A+)'][idx]}
                </button>`
            ).join('')}
          </div>
          <div style="display:flex;gap:6px;">
            <input type="text" id="g-gh-input" class="brass-input" style="width:185px;" placeholder="beibeifen/env-gaze/fixtures/nextjs-ai-saas" />
            <button class="brass-btn" id="btn-g-gh">${isZh ? '召唤 GitHub' : 'Fetch'}</button>
          </div>
        </div>

        <div class="grimoire-tabs">
          <button class="gtab-btn ${state.grimoireTab === 'source' ? 'active' : ''}" data-gtab="source">
            ${isZh ? `真本源码 (${state.files.length})` : `Source Files (${state.files.length})`}
          </button>
          <button class="gtab-btn ${state.grimoireTab === 'matrix' ? 'active' : ''}" data-gtab="matrix">
            ${isZh ? `全栈配置对照表 (${r.matrix.length})` : `Config Ledger (${r.matrix.length})`}
          </button>
          <button class="gtab-btn ${state.grimoireTab === 'export' ? 'active' : ''}" data-gtab="export">
            ${isZh ? '导出 Zod / .env.example' : 'Synthesize Zod / .env'}
          </button>
        </div>

        <div class="grimoire-body">
          ${
            state.grimoireTab === 'source'
              ? `<div style="padding:8px 14px;font-size:11.5px;color:var(--parchment-dim);border-bottom:1px solid rgba(156,124,76,0.14);background:rgba(12,14,15,0.8);">
                  ${
                    isZh
                      ? '试着切到「纯净画卷 (100/A+)」，然后在下方 "use client" 组件里敲入一行 process.env.SECRET_KEY ── 看血肉与巨眼瞬间反扑吞噬全屏！'
                      : 'Try loading Case III (Pure 100/A+), then type `process.env.SECRET_KEY` inside a "use client" file below to watch flesh violently erupt across the screen!'
                  }
                </div>
                <div class="grimoire-editor-split">
                  <div class="grimoire-filelist">
                    ${state.files
                      .map((f) => {
                        const act = f.path === activeFileObj?.path;
                        const leaking = leakFiles.has(f.path);
                        return `<div class="gfile-item ${act ? 'active' : ''}" data-gfile="${escapeHtml(f.path)}">
                          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${escapeHtml(f.path)}">${escapeHtml(f.path)}</span>
                          ${leaking ? `<span style="color:#d9685f;font-size:10px;">●</span>` : ''}
                        </div>`;
                      })
                      .join('')}
                  </div>
                  <textarea id="grimoire-code-ta" class="grimoire-textarea" spellcheck="false">${escapeHtml(
                    activeFileObj?.content ?? ''
                  )}</textarea>
                </div>`
              : state.grimoireTab === 'matrix'
                ? `<div style="overflow-x:auto;">
                    <table class="ledger-table">
                      <thead>
                        <tr>
                          <th>${isZh ? '环境变量' : 'Variable'}</th>
                          <th>${isZh ? '边界' : 'Scope'}</th>
                          ${surfaces.map((s) => `<th>${surfNames[s]}</th>`).join('')}
                          <th>${isZh ? '状态' : 'State'}</th>
                        </tr>
                      </thead>
                      <tbody>
                        ${r.matrix
                          .map((row) => {
                            const scopeTag = row.isPublicPrefix
                              ? isZh
                                ? '公开'
                                : 'public'
                              : row.reachedByClient
                                ? `<span class="seal-tag seal-carmine">${isZh ? '越界泄漏' : 'LEAKED'}</span>`
                                : isZh
                                  ? '服务端私有'
                                  : 'server';
                            const stTag =
                              row.status === 'leak'
                                ? `<span class="seal-tag seal-carmine">${isZh ? '血肉爆发' : 'Breach'}</span>`
                                : row.status === 'typo'
                                  ? `<span class="seal-tag seal-carmine">${isZh ? `误拼→${row.typoCandidate?.target ?? ''}` : 'Typo'}</span>`
                                  : row.status === 'drift'
                                    ? `<span class="seal-tag seal-ochre">${isZh ? '配置失配' : 'Drift'}</span>`
                                    : row.status === 'zombie'
                                      ? `<span style="color:var(--parchment-muted);">${isZh ? '零引用僵尸' : 'Zombie'}</span>`
                                      : `<span class="seal-tag seal-verdigris">${isZh ? '封印完好' : 'Synced'}</span>`;
                            return `<tr>
                              <td style="color:#ebd8b5;font-weight:600;">${escapeHtml(row.name)}</td>
                              <td>${scopeTag}</td>
                              ${surfaces.map((s) => `<td>${renderMatrixCell(row, s)}</td>`).join('')}
                              <td>${stTag}</td>
                            </tr>`;
                          })
                          .join('')}
                      </tbody>
                    </table>
                  </div>`
                : `<div style="padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:8px;border-bottom:1px solid rgba(156,124,76,0.16);flex-wrap:wrap;">
                    <div style="display:flex;gap:6px;flex-wrap:wrap;">
                      ${(
                        [
                          ['example', '.env.example'],
                          ['zod', 'Zod (env.ts)'],
                          ['t3', '@t3-oss/env'],
                          ['markdown', 'Markdown'],
                          ['sarif', 'SARIF 2.1'],
                        ] as Array<[ExportFormat, string]>
                      )
                        .map(
                          ([id, label]) =>
                            `<button class="brass-btn ${state.exportFormat === id ? 'active' : ''}" data-gexp="${id}">${label}</button>`
                        )
                        .join('')}
                    </div>
                    <div style="display:flex;gap:6px;">
                      <button class="brass-btn active" id="btn-g-copy">${isZh ? '复制文本' : 'Copy'}</button>
                      <button class="brass-btn" id="btn-g-dl">${isZh ? '下载' : 'Download'}</button>
                    </div>
                  </div>
                  <pre style="flex:1;padding:16px;background:var(--ledger-code);font-family:var(--font-mono);font-size:12px;line-height:1.6;color:#ded6c6;overflow:auto;">${escapeHtml(
                    exp.content
                  )}</pre>`
          }
        </div>
      `;
    }

    bindChromeEvents();
  }

  function bindChromeEvents() {
    const dirIn = document.getElementById('top-dir-input') as HTMLInputElement | null;
    dirIn?.addEventListener('change', () => {
      if (dirIn.files && dirIn.files.length > 0) {
        void handleLocalFolder(dirIn.files);
      }
    });

    document.getElementById('btn-top-outbreak')?.addEventListener('click', () => {
      if (state.report.healthScore === 100) {
        loadPreset('nextjs-ai-saas');
      } else {
        stageCtrl?.retriggerOutbreak();
      }
    });

    document.getElementById('btn-top-sound')?.addEventListener('click', () => {
      state.soundEnabled = !state.soundEnabled;
      stageCtrl?.setAudioEnabled(state.soundEnabled);
      renderOverlayChrome();
    });

    document.getElementById('btn-top-lang')?.addEventListener('click', () => {
      state.lang = state.lang === 'zh' ? 'en' : 'zh';
      stageCtrl?.updateReport(state.report, state.lang, false);
      renderOverlayChrome();
    });

    const openBtn = document.getElementById('btn-open-grimoire');
    if (openBtn) {
      openBtn.onclick = () => {
        state.grimoireOpen = !state.grimoireOpen;
        renderOverlayChrome();
      };
    }

    document.getElementById('btn-close-grimoire')?.addEventListener('click', () => {
      state.grimoireOpen = false;
      renderOverlayChrome();
    });

    document.querySelectorAll<HTMLElement>('[data-gpreset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.gpreset;
        if (id) loadPreset(id);
      });
    });

    const ghBtn = document.getElementById('btn-g-gh');
    const ghIn = document.getElementById('g-gh-input') as HTMLInputElement | null;
    ghBtn?.addEventListener('click', () => {
      const target = ghIn?.value.trim() || 'beibeifen/env-gaze/fixtures/nextjs-ai-saas';
      void scanGitHubRepo(target);
    });
    ghIn?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        const target = ghIn.value.trim() || 'beibeifen/env-gaze/fixtures/nextjs-ai-saas';
        void scanGitHubRepo(target);
      }
    });

    document.querySelectorAll<HTMLElement>('[data-gtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const t = btn.dataset.gtab as GrimoireTab | undefined;
        if (t) {
          state.grimoireTab = t;
          renderOverlayChrome();
        }
      });
    });

    document.querySelectorAll<HTMLElement>('[data-gfile]').forEach((el) => {
      el.addEventListener('click', () => {
        const p = el.dataset.gfile;
        if (p) {
          state.activeFile = p;
          renderOverlayChrome();
        }
      });
    });

    const ta = document.getElementById(
      'grimoire-code-ta'
    ) as HTMLTextAreaElement | null;
    ta?.addEventListener('input', () => {
      const f = state.files.find((x) => x.path === state.activeFile);
      if (!f) return;
      f.content = ta.value;
      if (editorDebounce !== undefined) window.clearTimeout(editorDebounce);
      editorDebounce = window.setTimeout(() => {
        state.report = analyzeWorkspace(state.files, {
          projectName: state.projectName,
        });
        stageCtrl?.updateReport(state.report, state.lang, false);
        const placardTitle = document.querySelector('.placard-title');
        if (placardTitle) {
          placardTitle.textContent = `ENV-GAZE  ·  ${state.report.projectName} (${state.report.healthScore}/${state.report.grade})`;
        }
      }, 220);
    });

    document.querySelectorAll<HTMLElement>('[data-gpatch-var]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const v = btn.dataset.gpatchVar;
        const s = btn.dataset.gpatchSurf as ConfigSurfaceKind | undefined;
        if (v && s && patchVariableIntoSurface(state.files, v, s)) {
          recomputeAndSyncStage(
            state.lang === 'zh'
              ? `已将 ${v} 铭刻补齐至 ${s}`
              : `Engraved ${v} into ${s}`,
            false
          );
        }
      });
    });

    document.querySelectorAll<HTMLElement>('[data-gexp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = btn.dataset.gexp as ExportFormat | undefined;
        if (fmt) {
          state.exportFormat = fmt;
          renderOverlayChrome();
        }
      });
    });

    document.getElementById('btn-g-copy')?.addEventListener('click', () => {
      const { content } = getExportPayload();
      void navigator.clipboard.writeText(content).then(() => {
        state.chronicleLine =
          state.lang === 'zh' ? '契约代码已拓印至剪贴板' : 'Copied to clipboard';
        renderOverlayChrome();
      });
    });

    document.getElementById('btn-g-dl')?.addEventListener('click', () => {
      const { filename, content } = getExportPayload();
      const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename.split('/').pop() ?? filename;
      a.click();
      URL.revokeObjectURL(url);
    });
  }

  renderOverlayChrome();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', initApp);
} else {
  initApp();
}
