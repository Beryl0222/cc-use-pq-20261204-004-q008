
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { LineageStore } from './store.js';
import { trackLineage } from './track.js';
import { queryRegion, traceRegion } from './graph.js';
import { reassessRuns } from './reassess.js';
import { renderCompositeSvg, type CompositeAnnotation } from './map.js';
import { renderCompositePng } from './png-map.js';
import { runScenarioVerification, verifyReports, type CheckResult } from './verify-scenario.js';
import {
  buildScenario,
  mapRegionsToTruth,
  ROUND_DESCRIPTIONS,
  SCENARIO_TRUTH,
  type Round,
  type ScenarioBundle,
} from './scenario.js';
import type { LineageReport } from './types.js';

export const DEMO_NOW = '2026-12-06T08:00:00.000Z';

export interface DemoResult {
  out: string;
  ok: boolean;
  passed: number;
  total: number;
  runs: { name: string; round: Round; runId: string; dataSha: string }[];
  artifacts: string[];
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + '\n');
}

/** 把报告区域映射为图上角色短标签（SVG 中文 / PNG ASCII）。 */
export function buildRoleLabels(report: LineageReport): { labels: Record<string, string>; ascii: Record<string, string> } {
  const mapping = mapRegionsToTruth(report, SCENARIO_TRUTH);
  const labels: Record<string, string> = {};
  const ascii: Record<string, string> = {};
  for (const [id, m] of mapping) {
    const t = m.timeIndex;
    let tag = id;
    if (m.role === 'P') tag = `P${t}`;
    else if (m.role === 'N') tag = 'N-NEW';
    else if (m.role === 'VE') tag = t === 2 ? 'VE2' : t === 3 ? 'VE3' : t === 4 ? 'VE4' : `VE${t}`;
    else if (m.role === 'V') {
      tag = t === 0 ? 'V0' : t === 1 ? 'V1' : t === 2 ? 'VW2' : t === 3 ? 'VW3' : t === 4 ? 'VW4' : 'VM5';
    }
    labels[id] = tag;
    ascii[id] = tag.replace(/[^\x20-\x7E]/g, '?');
  }
  return { labels, ascii };
}

function roleId(report: LineageReport, role: string, t: number): string | null {
  const mapping = mapRegionsToTruth(report, SCENARIO_TRUTH);
  return [...mapping.entries()].filter(([, m]) => m.role === role && m.timeIndex === t)
    .sort((a, b) => b[1].overlap - a[1].overlap)[0]?.[0] ?? null;
}

function pathText(report: LineageReport, direction: 'backward' | 'forward', time: string, id: string): string {
  const trace = traceRegion(report, time, id, direction);
  return trace.paths.map(p => {
    const hops = p.hops.map(h => `${h.from}→${h.to}[${h.relation},ov${h.overlapCells},${h.grade},s${h.score.toFixed(2)}]`).join(' / ');
    return `  路径 ${p.regionIds.join(' → ')}\n    证据: ${hops || '（起点）'}`;
  }).join('\n');
}

function buildTranscript(bundle: ScenarioBundle, reports: Record<Round, LineageReport>, checks: CheckResult[]): string {
  const v1 = reports.v1;
  const v2 = reports.v2;
  const v3 = reports.v3;
  const lines: string[] = [];
  lines.push('# 区域追查与查询核对记录（自动生成）');
  lines.push('');
  lines.push('场景：谷口冷区 T1→T2 分裂为西/东两支（镜像同分），T3 远侧 P 片因 P1 站失联在初版资料中不可见，');
  lines.push('T4 重现；T5 西/东两支汇合为 VM5，同时东北 N 为真实新生冷区。时刻间隔 6 小时。');
  lines.push('');
  lines.push('## 三轮版本');
  lines.push('');
  lines.push('| 版本 | 名称 | 资料摘要 | 区域数 | 分裂 | 汇合 | 无法确认 | 缺口桥接 | 同分边界 | 新生 |');
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |');
  for (const round of ['v1', 'v2', 'v3'] as Round[]) {
    const r = reports[round];
    const s = r.summary.relations;
    lines.push(`| ${round} | ${ROUND_DESCRIPTIONS[round].name} | ${r.dataHash.slice(0, 12)} | ${r.summary.regions} | ${s.split} | ${s.merge} | ${s.unconfirmed} | ${r.summary.gapBridges} | ${r.summary.ambiguousBoundaries} | ${s.birth} |`);
  }
  lines.push('');

  const v3Merge = roleId(v3, 'V', 5)!;
  const v3T0 = roleId(v3, 'V', 0)!;
  const v1T1 = roleId(v1, 'V', 1)!;
  const v1T4P = roleId(v1, 'P', 4)!;
  const v2T4P = roleId(v2, 'P', 4)!;
  const v3N = roleId(v3, 'N', 5)!;

  lines.push('## 1. 从汇合末端 T5·VM5 反查历史（第三轮完整资料）');
  lines.push('');
  lines.push(pathText(v3, 'backward', v3.times[5], v3Merge));
  lines.push('');
  const mergeAudit = v3.ledger.mergeAudits.find(m => m.regionId === v3Merge);
  lines.push(`**重叠量解释（汇合审计）**：${mergeAudit?.note ?? ''}`);
  lines.push('');
  lines.push('## 2. 从原区起点 T0·V0 正查来路（第三轮完整资料）');
  lines.push('');
  lines.push(pathText(v3, 'forward', v3.times[0], v3T0));
  lines.push('');
  lines.push('## 3. 远侧 P 片：初版从 T4 反查遭遇证据缺口');
  lines.push('');
  lines.push(pathText(v1, 'backward', v1.times[4], v1T4P));
  const gap = v1.gapBoundaries[0]?.links[0];
  if (gap) {
    lines.push('');
    lines.push(`缺口桥接 ${gap.id}：score=${gap.score.toFixed(3)}，重叠格 ${gap.overlapCells}，`
      + `质心位移 ${gap.centroidDistanceKm.toFixed(1)}km（闸门 ${gap.moveBudgetKm}km），缺测站点 [${gap.missingStations.join(',')}]，`
      + `缺测帧足迹状态 ${JSON.stringify(gap.gapCellStates)}。`);
    lines.push('结论：T3 只是测站失联造成的覆盖缺口，不能证明 P 冷区消失；关联判为“无法确认”，等待补测。');
  }
  lines.push('');
  lines.push('## 4. 补入 P1 的 T3 实测后（第二轮），同一查询得到连续链');
  lines.push('');
  lines.push(pathText(v2, 'backward', v2.times[4], v2T4P));
  const reassess12 = reassessRuns(v1, v2, ROUND_DESCRIPTIONS.v1.name, ROUND_DESCRIPTIONS.v2.name);
  for (const note of reassess12.notes) lines.push(`- 重判：${note}`);
  lines.push('');
  lines.push('## 5. T1 谷口区查询：两条同分来路与最优匹配枚举');
  lines.push('');
  const q1 = queryRegion(v1, v1.times[1], { kind: 'id', id: v1T1 });
  lines.push(q1.interpretation);
  for (const b of q1.optimalChoices) {
    if (!b.ambiguous) continue;
    lines.push(`- 边界 ${b.fromTime}→${b.toTime}：最优总分 ${b.optimalScore.toFixed(4)}，共 ${b.optimalCount} 个同分解：`);
    for (const m of b.optimalMatchings) {
      lines.push(`  - 匹配 ${m.assignment.map(a => `${a.from}→${a.to}`).join('，')}（score=${m.score.toFixed(4)}）`);
    }
  }
  lines.push('两条分裂关联的证据分量：');
  for (const l of q1.backward?.candidates.filter(l => l.selected && l.from === v1T1) ?? []) {
    lines.push(`- ${l.id}：score=${l.score.toFixed(4)} parts=${JSON.stringify(Object.fromEntries(Object.entries(l.parts).map(([k, v]) => [k, Number(v.toFixed(3))])))}`
      + ` 重叠格=${l.overlapCells} 共边=${l.boundaryContacts} 位移=${l.centroidDistanceKm.toFixed(1)}km 共同支持站=[${l.cellSupportedStations.join(',')}]`);
  }
  lines.push('');
  lines.push('## 6. 真实新生 N（T5）查询：无祖先、无被邻近合并');
  lines.push('');
  const qn = queryRegion(v3, v3.times[5], { kind: 'id', id: v3N });
  lines.push(qn.interpretation);
  lines.push(`N 区域 ${v3N}：${v3.frames[5].regions.find(r => r.id === v3N)?.cells} 格全部 confirmed，`
    + `出生审计 ${JSON.stringify(v3.ledger.birthAudits.filter(b => b.regionId === v3N))}。`);
  lines.push('');
  lines.push('## 7. 自动验收核对');
  lines.push('');
  lines.push('| 编号 | 核对项 | 结果 | 说明 |');
  lines.push('| --- | --- | --- | --- |');
  for (const c of checks) {
    lines.push(`| ${c.id} | ${c.title} | ${c.ok ? 'PASS' : 'FAIL'} | ${c.detail.replace(/\|/g, '／').replace(/\n/g, ' ').slice(0, 400)} |`);
  }
  lines.push('');
  return lines.join('\n');
}

export function runDemo(outDir = 'examples/valley-lineage'): DemoResult {
  const out = resolve(process.cwd(), outDir);
  rmSync(join(out, 'runs'), { recursive: true, force: true });
  mkdirSync(join(out, 'data'), { recursive: true });
  mkdirSync(join(out, 'runs'), { recursive: true });

  const bundle = buildScenario();
  writeJson(join(out, 'data', 'valley-lineage-v1-initial.json'), bundle.rounds.v1);
  writeJson(join(out, 'data', 'valley-lineage-v2-recovered.json'), bundle.rounds.v2);
  writeJson(join(out, 'data', 'valley-lineage-v3-supplement.json'), bundle.rounds.v3);
  writeJson(join(out, 'data', 'lineage-profile.json'), bundle.profile);
  writeJson(join(out, 'data', 'lineage-options.json'), bundle.options);
  writeJson(join(out, 'data', 'scenario-truth.json'), bundle.truth);

  const store = new LineageStore(join(out, 'runs'));
  const reports = {} as Record<Round, LineageReport>;
  const runs: DemoResult['runs'] = [];
  const artifacts: string[] = [];

  for (const round of ['v1', 'v2', 'v3'] as Round[]) {
    const desc = ROUND_DESCRIPTIONS[round];
    const { report } = trackLineage({
      dataset: bundle.rounds[round], profile: bundle.profile, options: bundle.options, now: DEMO_NOW,
    });
    reports[round] = report;
    const manifest = store.saveRun({ name: desc.name, report, dataset: bundle.rounds[round], profile: bundle.profile, force: true });
    const { labels, ascii } = buildRoleLabels(report);
    const svg = renderCompositeSvg(report, { labels, asciiLabels: ascii, title: desc.title, subtitle: `${desc.note} 数据摘要 ${report.dataHash.slice(0, 12)}` });
    const png = renderCompositePng(report, { labels, asciiLabels: ascii });
    store.writeArtifact(desc.name, 'composite.svg', svg);
    store.writeArtifact(desc.name, 'composite.png', png);
    artifacts.push(join('runs', desc.name, 'composite.svg'), join('runs', desc.name, 'composite.png'));
    runs.push({ name: desc.name, round, runId: manifest.runId, dataSha: manifest.dataSha256 });
  }

  // 主合成图：以第三轮完整证据为底图，叠加初版缺站 ghost 与关键标记。
  const v3 = reports.v3;
  const { labels, ascii } = buildRoleLabels(v3);
  const v3P3 = roleId(v3, 'P', 3)!;
  const p3Region = v3.frames[3].regions.find(r => r.id === v3P3)!;
  const v3N = roleId(v3, 'N', 5)!;
  const nRegion = v3.frames[5].regions.find(r => r.id === v3N)!;
  const annotation: CompositeAnnotation = {
    labels,
    asciiLabels: ascii,
    title: '降温区多时次来路合成图：谷口分裂再汇合 · 远侧中途缺站 · 真实新生',
    subtitle: '每 6 小时一图（T0..T5，2026-12-04T00Z → 2026-12-05T06Z）；'
      + `冷阈值 ${bundle.options.coldThresholdC}℃，移动闸门 ${bundle.options.maxMoveKm}km/时段；底图为第三轮补测后资料（${v3.dataHash.slice(0, 12)}）`,
    legendNote: '深蓝=确认冷格，浅蓝=仅可能降温；橙=分裂，绿=汇合，琥珀虚线=缺测无法确认桥接；'
      + 'T1 西/东两支分数相同，最优匹配并列保留；重叠量为共同冷格计数，分裂后再汇合的同一原部分只记一次。',
    ghostRegions: [{ timeIndex: 3, indices: p3Region.indices, stroke: '#d97706', label: 'P 盆足迹：T3 P1 失联，初版无图' }],
    markers: [
      { timeIndex: 3, x: p3Region.centroid.x, y: p3Region.centroid.y, kind: 'gap', text: 'T3 测站 P1 失联 → 无法确认', asciiText: 'T3 P1 OFFLINE' },
      { timeIndex: 5, x: nRegion.centroid.x, y: nRegion.centroid.y, kind: 'birth', text: 'N 真实新生冷区', asciiText: 'N NEW BIRTH' },
    ],
  };
  const mainSvg = renderCompositeSvg(v3, annotation);
  const mainPng = renderCompositePng(v3, annotation);
  writeFileSync(join(out, 'composite-lineage.svg'), mainSvg);
  writeFileSync(join(out, 'composite-lineage.png'), mainPng);
  artifacts.push('composite-lineage.svg', 'composite-lineage.png');

  const verification = verifyReports(reports, bundle);
  // 存储版本核对：三个版本清单可读，旧版初版的缺口结论原样保留。
  const storeList = store.list();
  const reloadedV1 = store.loadReport(ROUND_DESCRIPTIONS.v1.name);
  const storeChecks: CheckResult[] = [
    { id: 'store-three-versions', title: '运行存储保留三轮独立版本与摘要', ok: storeList.length === 3,
      detail: storeList.map(m => `${m.name}(${m.runId},${m.dataSha256.slice(0, 8)})`).join(', ') },
    { id: 'store-old-version-intact', title: '旧版 round1 重新加载后仍保留缺测桥接结论', ok: reloadedV1.summary.gapBridges === 1 && reloadedV1.gapBoundaries.length === 1,
      detail: `round1 gapBridges=${reloadedV1.summary.gapBridges}，ambiguous=${reloadedV1.summary.ambiguousBoundaries}` },
  ];
  const allChecks = [...verification.checks, ...storeChecks];
  const ok = verification.ok && storeChecks.every(c => c.ok);
  writeJson(join(out, 'verification.json'), {
    ok,
    generatedAt: DEMO_NOW,
    out,
    checks: allChecks,
    reassessments: verification.reassessments,
    runs,
    artifacts,
  });
  writeFileSync(join(out, 'query-transcript.md'), buildTranscript(bundle, reports, allChecks));
  artifacts.push('verification.json', 'query-transcript.md', 'data/');

  const failed = allChecks.filter(c => !c.ok);
  console.log(JSON.stringify({
    demo: 'valley-lineage',
    out,
    ok,
    checks: `${allChecks.length - failed.length}/${allChecks.length} passed`,
    failed: failed.map(c => ({ id: c.id, detail: c.detail })),
    runs,
    artifacts,
  }, null, 2));
  if (!ok) process.exitCode = 1;
  return { out, ok, passed: allChecks.length - failed.length, total: allChecks.length, runs, artifacts };
}

// 允许直接 `node dist/src/lineage/demo.js [--out DIR]` 运行。
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const outIndex = process.argv.indexOf('--out');
  const out = outIndex >= 0 ? process.argv[outIndex + 1] : 'examples/valley-lineage';
  runDemo(out);
}

// 测试复用：直接跑内置场景验收。
export { runScenarioVerification };
