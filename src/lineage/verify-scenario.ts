
import { deepStrictEqual } from 'node:assert/strict';
import { trackLineage } from './track.js';
import { queryRegion, traceRegion } from './graph.js';
import { reassessRuns } from './reassess.js';
import { renderCompositePng } from './png-map.js';
import { renderCompositeSvg } from './map.js';
import { buildScenario, mapRegionsToTruth, SCENARIO_TRUTH, type Round, type ScenarioBundle } from './scenario.js';
import type { LineageReport, LinkRecord } from './types.js';

export interface CheckResult {
  id: string;
  title: string;
  ok: boolean;
  detail: string;
  data?: unknown;
}

export interface ScenarioVerification {
  ok: boolean;
  checks: CheckResult[];
  reassessments: ReturnType<typeof reassessRuns>[];
}

function check(id: string, title: string, ok: boolean, detail: string, data?: unknown): CheckResult {
  return { id, title, ok, detail, data };
}

/** 按剧情角色（与真值格集重叠）找到某轮某时刻的区域编号。 */
function roleRegionId(report: LineageReport, role: string, timeIndex: number): string | null {
  const mapping = mapRegionsToTruth(report, SCENARIO_TRUTH);
  const hits = [...mapping.entries()]
    .filter(([, m]) => m.role === role && m.timeIndex === timeIndex)
    .sort((a, b) => b[1].overlap - a[1].overlap);
  return hits[0]?.[0] ?? null;
}

function boundaryAt(report: LineageReport, step: number, adjacent = true) {
  return [...report.boundaries, ...report.gapBoundaries].find(b => b.step === step && b.adjacent === adjacent);
}

export function verifyReports(
  rounds: Record<Round, LineageReport>,
  bundle: ScenarioBundle,
): ScenarioVerification {
  const v1 = rounds.v1;
  const v2 = rounds.v2;
  const v3 = rounds.v3;
  const checks: CheckResult[] = [];
  const add = (c: CheckResult): void => { checks.push(c); };

  // 0. 时刻序列。
  add(check('times-six', '六个 6 小时间隔时刻齐全',
    JSON.stringify(v1.times) === JSON.stringify(bundle.times) && v1.times.length === 6,
    v1.times.join(' | ')));

  // 1. 初版：T1 谷口单一 Y 区在 T2 分裂为西/东两支。
  const v1T1V = roleRegionId(v1, 'V', 1);
  const v1T2W = roleRegionId(v1, 'V', 2);
  const v1T2E = roleRegionId(v1, 'VE', 2);
  const step1 = boundaryAt(v1, 1);
  const splitEvent = step1?.events.find(e => e.kind === 'split');
  const splitLinks = v1T1V ? step1?.links.filter(l => l.from === v1T1V && l.selected) ?? [] : [];
  add(check('split-detected', 'T1→T2 谷口冷区被判为分裂（两支都进入规范图）',
    !!splitEvent && splitLinks.length === 2 && !!v1T2W && !!v1T2E && v1T2W !== v1T2E,
    `T1V=${v1T1V}；T2 西=${v1T2W} 东=${v1T2E}；分裂事件：${splitEvent?.detail ?? '缺失'}`,
    { splitLinks: splitLinks.map(l => ({ id: l.id, score: l.score, overlap: l.overlapCells })) }));

  // 2. 镜像同分：两条分裂关联分数相同，最优全匹配有两个同分最优解，不得指定唯一。
  const [westLink, eastLink] = [...splitLinks].sort((a, b) => a.to.localeCompare(b.to));
  const tieExact = !!westLink && !!eastLink && Math.abs(westLink.score - eastLink.score) <= v1.options.tieEps
    && westLink.overlapCells === eastLink.overlapCells
    && westLink.boundaryContacts === eastLink.boundaryContacts;
  const tiedMatchings = (step1?.optimalMatchings ?? []).filter(m =>
    Math.abs(m.score - step1!.optimalScore) <= v1.options.tieEps);
  const distinctTies = new Set(tiedMatchings.map(m => m.assignment.map(a => a.to).sort().join('|'))).size;
  add(check('split-tie-not-unique', '分裂两支边缘/位置证据同分，最优匹配枚举保留两个同分解',
    tieExact && step1?.ambiguous === true && step1.optimalCount >= 2 && distinctTies >= 2,
    `两支分数 ${westLink?.score.toFixed(6)} / ${eastLink?.score.toFixed(6)}（重叠 ${westLink?.overlapCells}/${eastLink?.overlapCells}，共边 ${westLink?.boundaryContacts}/${eastLink?.boundaryContacts}）；`
      + `最优匹配数=${step1?.optimalCount}，不同去向组合=${distinctTies}`,
    { optimalCount: step1?.optimalCount, matchings: step1?.optimalMatchings }));

  // 3. 查询 T1 区域时能看到两个可能去向与同分提示。
  if (v1T1V) {
    const q = queryRegion(v1, v1.times[1], { kind: 'id', id: v1T1V });
    const forward = traceRegion(v1, v1.times[1], v1T1V, 'forward');
    // 正向去向只统计从该区域出发的选中边（candidates 还包含来自 T0 的入边）。
    const candidateDest = new Set(
      forward.candidates.filter(l => l.selected && l.from === v1T1V).map(l => l.to));
    add(check('query-shows-alternatives', '从 T1 谷口区查询可见两支并列去向且标记不唯一',
      q.ambiguous === true && forward.ambiguous === true && candidateDest.size === 2
        && q.optimalChoices.some(b => b.ambiguous),
      `候选去向 ${[...candidateDest].join('、')}；解释：${q.interpretation}；提示：${forward.notes.join('；')}`));
  }

  // 4. 远侧 P：v1 的 T3 因 P1 缺测没有区域，T2→T4 只能建无法确认桥接。
  const v1T2P = roleRegionId(v1, 'P', 2);
  const v1T4P = roleRegionId(v1, 'P', 4);
  const v1T3P = roleRegionId(v1, 'P', 3);
  const gap = v1.gapBoundaries[0];
  const gapLink = gap?.links[0];
  add(check('gap-unconfirmed-v1', '初版 T3 测站失联：P 片缺席，T2→T4 为无法确认桥接而非消失+新生',
    v1.gapBoundaries.length === 1 && v1T3P === null && !!v1T2P && !!v1T4P
      && gapLink?.from === v1T2P && gapLink.to === v1T4P
      && gapLink.missingStations.includes('P1') && gap.events.some(e => e.kind === 'unconfirmed')
      && v1.summary.gapBridges === 1,
    `T3 映射到 P 的区域=${v1T3P ?? '无'}；桥接 ${gapLink?.id}，缺站 [${gapLink?.missingStations.join(',')}]；`
      + `缺测帧足迹状态 ${JSON.stringify(gapLink?.gapCellStates ?? {})}`,
    { gapLink }));

  // 5. 互不关联的另一侧：P 与 V/VE/N 之间没有任何规范边，同刻格集不相交。
  const pIds = new Set(v1.frames.flatMap(f => f.regions.filter(r => mapRegionsToTruth(v1, SCENARIO_TRUTH).get(r.id)?.role === 'P').map(r => r.id)));
  const crossEdges = v1.graph.edges.filter(e =>
    (pIds.has(e.from) !== pIds.has(e.to)) && (pIds.has(e.from) || pIds.has(e.to)));
  let sharedCells = 0;
  for (const frame of v1.frames) {
    const mapping = mapRegionsToTruth(v1, SCENARIO_TRUTH);
    const pRegions = frame.regions.filter(r => mapping.get(r.id)?.role === 'P');
    const otherRegions = frame.regions.filter(r => ['V', 'VE', 'N'].includes(mapping.get(r.id)?.role ?? ''));
    const pSet = new Set(pRegions.flatMap(r => r.indices));
    for (const r of otherRegions) sharedCells += r.indices.filter(i => pSet.has(i)).length;
  }
  add(check('other-side-independent', '远侧 P 与谷口 V/新生 N 全程无关联边、无格点重叠',
    crossEdges.length === 0 && sharedCells === 0,
    `跨角色边 ${crossEdges.length} 条；同刻共享格点 ${sharedCells} 个`));

  // 6. T5 分裂两支重新汇合为一个区域，汇合审计无重复声称。
  const v1T4W = roleRegionId(v1, 'V', 4);
  const v1T4E = roleRegionId(v1, 'VE', 4);
  const v1T5M = roleRegionId(v1, 'V', 5);
  const step4 = boundaryAt(v1, 4);
  const mergeEvent = step4?.events.find(e => e.kind === 'merge');
  const mergeAudit = v1.ledger.mergeAudits.find(m => m.regionId === v1T5M);
  const incomingOverlapSum = mergeAudit ? mergeAudit.incoming.reduce((n, i) => n + i.overlapCells, 0) : -1;
  add(check('merge-detected-and-ledger', 'T4→T5 两支汇合；重叠并集去重、重复声称=0、新格点单列',
    !!mergeEvent && mergeEvent.actors.includes(v1T4W!) && mergeEvent.actors.includes(v1T4E!) && !!v1T5M
      && !!mergeAudit && mergeAudit.doubleClaimedCells === 0
      && mergeAudit.uniqueInheritedCells === incomingOverlapSum
      && mergeAudit.note.includes('只计一次'),
    mergeAudit?.note ?? '缺少汇合审计',
    mergeAudit));

  // 7. 整条分裂-汇合链是同一个连通分量；原区域部分没有被拆成两条历史。
  const vRoleIds = new Set<string>();
  for (let t = 0; t < 6; t++) {
    for (const role of ['V', 'VE']) {
      const id = roleRegionId(v1, role, t);
      if (id) vRoleIds.add(id);
    }
  }
  const component = v1.components.find(c => c.regionIds.includes(v1T1V!));
  const missingFromComponent = [...vRoleIds].filter(id => !component?.regionIds.includes(id));
  add(check('split-merge-one-component', '分裂再汇合的全部区域属于同一条来路分量',
    !!component && missingFromComponent.length === 0
      && component.kinds.includes('split') && component.kinds.includes('merge'),
    `分量 ${component?.id} 含 ${component?.regionIds.length} 个区域；角色区域 ${vRoleIds.size} 个；遗漏 [${missingFromComponent.join(',')}]；kinds=[${component?.kinds.join(',')}]`,
    component));

  // 8. 出生记账：V/VE/P 都不是新生；只有 T5 的 N。
  const birthIds = new Set(v1.ledger.birthAudits.map(b => b.regionId));
  const birthRoles = [...birthIds].map(id => mapRegionsToTruth(v1, SCENARIO_TRUTH).get(id)?.role ?? '?');
  const nId = roleRegionId(v1, 'N', 5);
  add(check('only-true-new-zone-is-birth', '多次补测前的初版中，唯一新生是 T5 东北 N；分裂支/汇合区/重现 P 均不记出生',
    birthIds.size === 1 && birthIds.has(nId!) && birthRoles[0] === 'N',
    `出生区域 [${[...birthIds].join(',')}]，角色 [${birthRoles.join(',')}]；N=${nId}，${nId ? v1.frames[5].regions.find(r => r.id === nId)?.cells : 0} 格全 confirmed`));

  // 9. N 与任何区域无规范边，且邻近候选都被移动闸门/证据规则拒绝。
  const nRegion = v1.frames[5].regions.find(r => r.id === nId);
  const nEdges = v1.graph.edges.filter(e => e.from === nId || e.to === nId);
  const nCandidates = [...v1.boundaries].flatMap(b => b.links).filter(l => l.from === nId || l.to === nId);
  const nAllRejected = nCandidates.every(l => !l.selected);
  const nGateRejected = nCandidates.every(l => !l.feasible || (!l.overlapCells && !l.boundaryContacts));
  add(check('new-zone-not-merged-by-proximity', '真实新生 N 不与近侧冷区合并；距离/移动闸门外的候选一律不选',
    nEdges.length === 0 && nAllRejected && nGateRejected && (nRegion?.confirmedCells ?? 0) === nRegion?.cells,
    nCandidates.map(l => `${l.id} score=${l.score.toFixed(3)} feasible=${l.feasible} ov=${l.overlapCells} edge=${l.boundaryContacts} cd=${l.centroidDistanceKm.toFixed(1)} selected=${l.selected}`).join('；'),
    { nCandidates }));

  // 10. 从汇合末端 T5 反向查到 T0 的完整历史（两条支路径）。
  if (v1T5M) {
    const back = traceRegion(v1, v1.times[5], v1T5M, 'backward');
    const reachesT0 = back.paths.some(p => p.regionIds.includes(roleRegionId(v1, 'V', 0)!));
    const hasSplitAndMerge = back.paths.some(p => p.relations.includes('split'))
      && back.paths.some(p => p.relations.includes('merge'));
    add(check('trace-from-merge-endpoint', '从 T5 汇合区反查可经两支追溯到 T0 原区，含分裂与汇合',
      reachesT0 && hasSplitAndMerge && back.paths.length >= 2,
      back.paths.map(p => p.regionIds.join('→') + ' [' + p.relations.join('/') + ']').join('\n  ')));
  }

  // 11. 从 T0 原区正向查到 T5 汇合（两条路径在汇合端相遇）。
  const v1T0V = roleRegionId(v1, 'V', 0);
  if (v1T0V) {
    const fwd = traceRegion(v1, v1.times[0], v1T0V, 'forward');
    const reachesMerge = fwd.paths.some(p => p.regionIds.at(-1) === v1T5M);
    add(check('trace-from-origin-endpoint', '从 T0 原区正查可见分裂两支并在 T5 汇合',
      reachesMerge && fwd.paths.length >= 2 && fwd.paths.every(p => p.relations.includes('split') || p.relations.includes('continue')),
      fwd.paths.map(p => p.regionIds.join('→') + ' [' + p.relations.join('/') + ']').join('\n  ')));
  }

  // 12. 初版 P 的反向历史显式带跨缺测 unconfirmed 跳边。
  if (v1T4P) {
    const backP = traceRegion(v1, v1.times[4], v1T4P, 'backward');
    const gapPath = backP.paths.find(p => p.hops.some(h => h.acrossGap && h.relation === 'unconfirmed'));
    add(check('trace-p-gap-evidence', '从 T4 重现的 P 反查得到跨 T3 缺测的无法确认跳边及缺口站点',
      !!gapPath && backP.notes.some(n => n.includes('缺测')),
      (gapPath?.regionIds.join('→') ?? '无路径') + '\n' + backP.notes.join('；')));
  }

  // 13. v2：补回 P1 的 T3 实测后，缺口被两段相邻 continue 链取代。
  const v2T3P = roleRegionId(v2, 'P', 3);
  const v2T2P = roleRegionId(v2, 'P', 2);
  const v2T4P = roleRegionId(v2, 'P', 4);
  const reassess12 = reassessRuns(v1, v2, 'round1-initial', 'round2-recovered');
  const resolution = reassess12.gapResolutions[0];
  add(check('v2-gap-reassessed', '第二轮补测后 P 链经 T3 P3 连续，旧缺口桥接被重新判定',
    v2.gapBoundaries.length === 0 && v2.summary.relations.unconfirmed === 0
      && !!v2T3P && v2.frames[3].regions.find(r => r.id === v2T3P)?.stations.includes('P1') === true
      && resolution?.resolved === true && resolution.newPath.length === 2,
    resolution?.note ?? '无缺口重判记录',
    reassess12));

  // 14. v3：再补 PX 后 P 链格点/站点证据增强，且 v1/v2 报告对象不受影响（旧版可核对）。
  const v3T3P = roleRegionId(v3, 'P', 3);
  const v3P3 = v3.frames[3].regions.find(r => r.id === v3T3P);
  const v2P3 = v2.frames[3].regions.find(r => r.id === v2T3P);
  const reassess23 = reassessRuns(v2, v3, 'round2-recovered', 'round3-supplement');
  const pxChange = reassess23.linkChanges.some(c => c.addedStations.includes('PX'));
  add(check('v3-supplement-strengthens', '第三轮补入 PX 后 P 链支持站与确认格增多，重判差异可追溯',
    v3P3?.stations.includes('PX') === true && (v3P3?.confirmedCells ?? 0) > (v2P3?.confirmedCells ?? 0)
      && reassess23.dataChanged === true && pxChange,
    `T3 P 确认格 ${v2P3?.confirmedCells}→${v3P3?.confirmedCells}，区域格 ${v2P3?.cells}→${v3P3?.cells}；`
      + `含 PX 新增支持的关联变化 ${reassess23.linkChanges.filter(c => c.addedStations.includes('PX')).length} 条`));

  // 15. 确定性：同输入同选项（固定时间戳）两次报告完全一致。
  const again = trackLineage({ dataset: bundle.rounds.v3, profile: bundle.profile, options: bundle.options, now: v3.createdAt });
  let deterministic = true;
  let detail = '重复追查报告完全一致';
  try {
    deepStrictEqual(again.report, v3);
  } catch (error) {
    deterministic = false;
    detail = error instanceof Error ? error.message.slice(0, 500) : String(error);
  }
  add(check('deterministic-rerun', '相同资料/模型/选项可重跑且结果逐字段一致', deterministic, detail));

  // 16. 地图产物可生成：SVG 含关键中文叙事词；PNG 是合法 PNG。
  const svg = renderCompositeSvg(v3, {
    title: '验收用合成图',
    labels: {},
  });
  const png = renderCompositePng(v3, {});
  const pngOk = png.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    && png.includes(Buffer.from('IEND'));
  add(check('map-renderable', '多时次合成图 SVG/PNG 均可由报告重渲染',
    svg.includes('分裂') && svg.includes('合并') && pngOk && png.length > 10000,
    `svg ${svg.length} 字符；png ${png.length} 字节，签名合法=${pngOk}`));

  const ok = checks.every(c => c.ok);
  return { ok, checks, reassessments: [reassess12, reassess23] };
}

/** 测试入口：构造场景、跑三轮、执行全部核对。 */
export function runScenarioVerification(): ScenarioVerification {
  const bundle = buildScenario();
  const now = '2026-12-06T00:00:00.000Z';
  const rounds = {
    v1: trackLineage({ dataset: bundle.rounds.v1, profile: bundle.profile, options: bundle.options, now }).report,
    v2: trackLineage({ dataset: bundle.rounds.v2, profile: bundle.profile, options: bundle.options, now }).report,
    v3: trackLineage({ dataset: bundle.rounds.v3, profile: bundle.profile, options: bundle.options, now }).report,
  };
  return verifyReports(rounds, bundle);
}

/** 供演示/测试取关键链路的链接摘要。 */
export function linkSummary(link: LinkRecord): Record<string, unknown> {
  return {
    id: link.id, relation: link.id, score: Number(link.score.toFixed(4)), grade: link.grade,
    overlapCells: link.overlapCells, boundaryContacts: link.boundaryContacts,
    centroidDistanceKm: Number(link.centroidDistanceKm.toFixed(2)),
    feasible: link.feasible, selected: link.selected, acrossGap: link.acrossGap,
    cellSupportedStations: link.cellSupportedStations, missingStations: link.missingStations,
    reasons: link.reasons, gaps: link.gaps,
  };
}
