import type { GazeReport } from './types.js';

/**
 * Formats a GazeReport as OASIS SARIF 2.1.0 JSON for GitHub Code Scanning / Security tab.
 */
export function formatReportAsSarif(report: GazeReport): string {
  const rulesMap = new Map<
    string,
    { id: string; shortDescription: { text: string }; defaultConfiguration: { level: string } }
  >();

  for (const issue of report.issues) {
    if (!rulesMap.has(issue.code)) {
      rulesMap.set(issue.code, {
        id: issue.code,
        shortDescription: { text: issue.title },
        defaultConfiguration: {
          level:
            issue.severity === 'critical'
              ? 'error'
              : issue.severity === 'warning'
                ? 'warning'
                : 'note',
        },
      });
    }
  }

  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'env-gaze',
            informationUri: 'https://github.com/beibeifen/env-gaze',
            version: '1.0.0',
            rules: Array.from(rulesMap.values()),
          },
        },
        results: report.issues.map((issue) => ({
          ruleId: issue.code,
          level:
            issue.severity === 'critical'
              ? 'error'
              : issue.severity === 'warning'
                ? 'warning'
                : 'note',
          message: {
            text: `${issue.title}. ${issue.message} Fix: ${issue.suggestion}`,
          },
          locations: issue.file
            ? [
                {
                  physicalLocation: {
                    artifactLocation: { uri: issue.file },
                    region: { startLine: issue.line ?? 1 },
                  },
                },
              ]
            : [],
        })),
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}

/**
 * Formats a GazeReport as a clean GitHub Pull Request Markdown comment.
 */
export function formatReportAsMarkdown(report: GazeReport): string {
  const badgeColor =
    report.healthScore >= 88
      ? 'brightgreen'
      : report.healthScore >= 70
        ? 'yellow'
        : 'crimson';
  const lines: string[] = [
    `## 👁️ env-gaze Report — \`${report.projectName}\``,
    '',
    `![Health Score](https://img.shields.io/badge/env--gaze-${report.healthScore}%2F100%20(${encodeURIComponent(report.grade)})-${badgeColor})`,
    '',
    `| Metric | Count |`,
    `| :--- | ---: |`,
    `| **Health Score** | **${report.healthScore} / 100 (${report.grade})** |`,
    `| **Code Files Scanned** | ${report.stats.filesScanned} |`,
    `| **Env Variables Tracked** | ${report.stats.totalEnvVars} |`,
    `| **Client-Bundle Secret Leaks** | ${report.stats.leakCount} |`,
    `| **Critical / Warning / Info** | ${report.stats.criticalCount} / ${report.stats.warningCount} / ${report.stats.infoCount} |`,
    '',
  ];

  if (report.leaks.length > 0) {
    lines.push('### 🚨 Client-Bundle Secret Leak Paths', '');
    for (const leak of report.leaks) {
      lines.push(
        `- **\`${leak.envName}\`** (${leak.kind}):`,
        `  - Path: ${leak.chain.map((h) => `\`${h.file}:${h.line}\``).join(' → ')}`,
        `  - Fix: ${leak.remediation}`
      );
    }
    lines.push('');
  }

  if (report.issues.length > 0) {
    lines.push('### 📋 Diagnostics', '');
    for (const issue of report.issues.slice(0, 25)) {
      const icon =
        issue.severity === 'critical'
          ? '🔴'
          : issue.severity === 'warning'
            ? '🟡'
            : '🔵';
      const loc = issue.file ? ` (\`${issue.file}:${issue.line ?? 1}\`)` : '';
      lines.push(`- ${icon} **[${issue.code}]** ${issue.title}${loc}`);
    }
    lines.push('');
  } else {
    lines.push('✅ **Zero environment leaks or configuration drift detected!**', '');
  }

  return lines.join('\n');
}
