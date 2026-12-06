
import {
  enumerateOptimalMatchings,
  isMatchable,
} from './evidence.js';
import type {
  BoundaryReport,
  GraphEdge,
  LineageComponent,
  LineageOptions,
  LineageReport,
  LinkRecord,
  QueryResult,
  RelationEvent,
  RelationKind,
  RegionRecord,
  TracePath,
  TraceResult,
} from './types.js';

/** 规范图选边：所有通过实质证据与分数门槛的关联；每节点度数受 maxDegree 限制。 */
export function selectCanonicalLinks(links: LinkRecord[], options: LineageOptions): Set<string> {
  const chosen = new Set<string>();
  const candidates = links.filter(l => isMatchable(l, options.linkScoreFloor));
  // 先按分数确定性排序，再做度数裁剪。
  const ordered = [...candidates].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  const degree = new Map<string, number>();
  for (const link of ordered) {
    const outDegree = degree.get(link.from) ?? 0;
    const inDegree = degree.get(link.to) ?? 0;
    if (outDegree >= options.maxDegree || inDegree >= options.maxDegree) continue;
    chosen.add(link.id);
    degree.set(link.from, outDegree + 1);
    degree.set(link.to, inDegree + 1);
  }
  for (const link of links) link.selected = chosen.has(link.id);
  return chosen;
}

function gradeRank(grade: LinkRecord['grade']): number {
  return grade === 'strong' ? 3 : grade === 'supported' ? 2 : grade === 'tentative' ? 1 : 0;
}

/** 依据一个时段内已选边的度模式分类 继续 / 分裂 / 合并 / 无法确认。 */
export function classifyEvents(
  step: number,
  fromTime: string,
  toTime: string,
  adjacent: boolean,
  links: LinkRecord[],
  selectedIds: Set<string>,
): RelationEvent[] {
  const selected = links.filter(l => selectedIds.has(l.id));
  const events: RelationEvent[] = [];
  const relationByLink = new Map<string, RelationKind>();

  if (!adjacent) {
    // 跨缺测帧的桥接：即使两端格点重叠很好，中间时刻没有直接观测，整体只能判无法确认。
    const confidence = selected.reduce<LinkRecord['grade']>((worst, l) =>
      gradeRank(l.grade) < gradeRank(worst) ? l.grade : worst, 'strong');
    for (const link of selected) relationByLink.set(link.id, 'unconfirmed');
    events.push({
      kind: 'unconfirmed', segment: step, fromTime, toTime,
      actors: [...new Set(selected.flatMap(l => [l.from, l.to]))].sort(),
      links: selected.map(l => l.id),
      confidence,
      detail: `跨越缺测时段的来路桥接：${selected.map(l => `${l.from}→${l.to}`).join('、')}；`
        + '缺测只造成证据缺口，不能证明冷区曾经消失，待补入实测后重新判定。',
    });
    return events;
  }

  const outgoing = new Map<string, LinkRecord[]>();
  const incoming = new Map<string, LinkRecord[]>();
  for (const link of selected) {
    outgoing.set(link.from, [...(outgoing.get(link.from) ?? []), link]);
    incoming.set(link.to, [...(incoming.get(link.to) ?? []), link]);
  }

  for (const [parent, outs] of outgoing) {
    if (outs.length >= 2) {
      for (const l of outs) relationByLink.set(l.id, 'split');
      const confidence = outs.reduce<LinkRecord['grade']>((worst, l) =>
        gradeRank(l.grade) < gradeRank(worst) ? l.grade : worst, 'strong');
      events.push({
        kind: 'split', segment: step, fromTime, toTime,
        actors: [parent, ...outs.map(l => l.to)].sort(),
        links: outs.map(l => l.id).sort(),
        confidence,
        detail: `区域 ${parent} 在该时段一分为二（${outs.map(l => `${l.to} 重叠 ${l.overlapCells} 格`).join('，')}）；`
          + '两支都有格点/边缘证据，按分裂分别追查，不能把任一支当作原区的唯一延续。',
      });
    }
  }

  for (const [child, ins] of incoming) {
    if (ins.length >= 2) {
      for (const l of ins) relationByLink.set(l.id, 'merge');
      const confidence = ins.reduce<LinkRecord['grade']>((worst, l) =>
        gradeRank(l.grade) < gradeRank(worst) ? l.grade : worst, 'strong');
      events.push({
        kind: 'merge', segment: step, fromTime, toTime,
        actors: [...ins.map(l => l.from), child].sort(),
        links: ins.map(l => l.id).sort(),
        confidence,
        detail: `区域 ${child} 由 ${ins.map(l => l.from).join('、')} 汇合而成`
          + `（重叠 ${ins.map(l => `${l.from}:${l.overlapCells} 格`).join('，')}）；同一原部分不重复记账。`,
      });
    }
  }

  // 未参与多连模式的边按 1-1 继续或证据不足处理。
  const multiLinks = new Set(events.flatMap(e => e.links));
  for (const link of selected) {
    if (multiLinks.has(link.id)) continue;
    // 结构证据（重叠/共边/共同站点）达到 supported 即判继续；
    // possible 格点与不确定性保留在 link.grade/gaps 中供查询核对，不把整条链打成缺口。
    const isUnconfirmed = link.grade === 'tentative' || link.grade === 'weak';
    const kind: RelationKind = isUnconfirmed ? 'unconfirmed' : 'continue';
    relationByLink.set(link.id, kind);
    events.push({
      kind, segment: step, fromTime, toTime,
      actors: [link.from, link.to], links: [link.id],
      confidence: link.grade,
      detail: kind === 'continue'
        ? `区域 ${link.from} 继续为 ${link.to}（重叠 ${link.overlapCells} 格，共边 ${link.boundaryContacts} 对，评分 ${link.score.toFixed(3)}，等级 ${link.grade}）。`
        : `区域 ${link.from}→${link.to} 仅有暂定性证据（${link.reasons.join('；')}），列为无法确认。`,
    });
  }
  return events;
}

export function buildGraph(report: Pick<LineageReport, 'frames' | 'boundaries' | 'gapBoundaries'>): LineageReport['graph'] {
  const nodes = new Set<string>();
  for (const frame of report.frames) for (const region of frame.regions) nodes.add(region.id);
  const edges: GraphEdge[] = [];
  for (const boundary of [...report.boundaries, ...report.gapBoundaries]) {
    // 事件里的关系映射通过重算得到：直接从事件构造 linkId -> relation。
    const relationOf = new Map<string, RelationKind>();
    for (const event of boundary.events) {
      for (const linkId of event.links) relationOf.set(linkId, event.kind);
    }
    for (const link of boundary.links) {
      if (!link.selected) continue;
      nodes.add(link.from);
      nodes.add(link.to);
      edges.push({
        id: `edge:${link.id}`,
        step: link.step,
        fromTime: link.fromTime,
        toTime: link.toTime,
        from: link.from,
        to: link.to,
        relation: relationOf.get(link.id) ?? (link.acrossGap ? 'unconfirmed' : 'continue'),
        acrossGap: link.acrossGap,
        grade: link.grade,
        score: link.score,
        overlapCells: link.overlapCells,
        linkId: link.id,
      });
    }
  }
  edges.sort((a, b) => a.step - b.step || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { nodes: [...nodes].sort(), edges };
}

function regionIndex(report: LineageReport): Map<string, RegionRecord> {
  const map = new Map<string, RegionRecord>();
  for (const frame of report.frames) for (const region of frame.regions) map.set(region.id, region);
  return map;
}

/** 规范图无向连通分量：分裂两支在汇合后重新连通，整条链只算一条来路。 */
export function lineageComponents(report: LineageReport): LineageComponent[] {
  const adjacency = new Map<string, Set<string>>();
  for (const id of report.graph.nodes) adjacency.set(id, new Set());
  for (const edge of report.graph.edges) {
    adjacency.get(edge.from)?.add(edge.to);
    adjacency.get(edge.to)?.add(edge.from);
  }
  const regionById = regionIndex(report);
  const seen = new Set<string>();
  const components: LineageComponent[] = [];
  for (const start of report.graph.nodes) {
    if (seen.has(start)) continue;
    const member: string[] = [];
    const stack = [start];
    seen.add(start);
    while (stack.length) {
      const current = stack.pop()!;
      member.push(current);
      for (const next of adjacency.get(current) ?? []) {
        if (!seen.has(next)) {
          seen.add(next);
          stack.push(next);
        }
      }
    }
    const records = member.map(id => regionById.get(id)).filter((r): r is RegionRecord => !!r);
    const minIndex = Math.min(...records.map(r => r.timeIndex));
    const maxIndex = Math.max(...records.map(r => r.timeIndex));
    const kinds = new Set<RelationKind>();
    for (const edge of report.graph.edges) {
      if (member.includes(edge.from) && member.includes(edge.to)) kinds.add(edge.relation);
    }
    // 出生端点（无入边）与窗口最早帧节点都作为来源候选。
    const incoming = new Set(report.graph.edges.map(e => e.to));
    const origins = records.filter(r => r.timeIndex === minIndex && !incoming.has(r.id)).map(r => r.id).sort();
    components.push({
      id: `C${components.length + 1}`,
      regionIds: member.sort(),
      timeFrom: records.find(r => r.timeIndex === minIndex)?.time ?? '',
      timeTo: records.find(r => r.timeIndex === maxIndex)?.time ?? '',
      timeIndexSpan: [minIndex, maxIndex],
      kinds: [...kinds].sort(),
      originRegionIds: origins.length ? origins : records.filter(r => r.timeIndex === minIndex).map(r => r.id).sort(),
    });
  }
  return components.sort((a, b) => a.timeIndexSpan[0] - b.timeIndexSpan[0] || a.id.localeCompare(b.id));
}

function linksAt(report: LineageReport, regionId: string): LinkRecord[] {
  const all = [...report.boundaries, ...report.gapBoundaries].flatMap(b => b.links);
  return all.filter(l => l.from === regionId || l.to === regionId)
    .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

function traceDirection(report: LineageReport, startId: string, direction: 'backward' | 'forward'): TracePath[] {
  const byId = regionIndex(report);
  const edges = report.graph.edges;
  const paths: TracePath[] = [];
  // 路径始终以查询起点开头，按追查方向排列：
  // forward: 起点 -> 更晚区域；backward: 起点 -> 更早区域。hops 与 regionIds 相邻对应。
  const walk = (current: string, ids: string[], chain: GraphEdge[], seen: Set<string>): void => {
    const next = edges.filter(e => direction === 'forward' ? e.from === current : e.to === current);
    if (next.length === 0) {
      paths.push({
        regionIds: [...ids],
        times: ids.map(id => byId.get(id)?.time ?? ''),
        hops: [...chain],
        relations: chain.map(h => h.relation),
      });
      return;
    }
    for (const edge of next) {
      const other = direction === 'forward' ? edge.to : edge.from;
      if (seen.has(other)) continue; // 图按时间 DAG，双保险防环
      seen.add(other);
      ids.push(other);
      chain.push(edge);
      walk(other, ids, chain, seen);
      chain.pop();
      ids.pop();
      seen.delete(other);
    }
  };
  walk(startId, [startId], [], new Set([startId]));
  return paths;
}

export function traceRegion(report: LineageReport, time: string, regionId: string, direction: 'backward' | 'forward'): TraceResult {
  const region = regionIndex(report).get(regionId);
  const notes: string[] = [];
  if (!region) {
    return {
      start: { time, timeIndex: -1, regionId },
      direction, paths: [], candidates: [], ambiguous: false,
      notes: ['未找到该区域编号'],
    };
  }
  const candidates = linksAt(report, regionId);
  const touchedBoundaries = [...report.boundaries, ...report.gapBoundaries]
    .filter(b => b.links.some(l => l.from === regionId || l.to === regionId));
  const ambiguous = touchedBoundaries.some(b => b.ambiguous);
  if (ambiguous) {
    const boundary = touchedBoundaries.find(b => b.ambiguous)!;
    notes.push(`时段 ${boundary.fromTime}→${boundary.toTime} 存在 ${boundary.optimalCount} 个总分相同的最优匹配，不能把其中任意一个当作唯一答案`);
  }
  const gapLink = candidates.find(l => l.acrossGap);
  if (gapLink) notes.push(`该区域牵涉跨缺测桥接边 ${gapLink.id}，关联为无法确认，需补入缺测时刻实测后重判`);
  const onlyProximity = candidates.length > 0 && candidates.every(l => !l.selected && (l.overlapCells === 0 && l.boundaryContacts === 0));
  if (onlyProximity) notes.push('周边候选只有位置接近证据，未形成格点/边缘/共同站点传递，系统未将其合并');
  const paths = traceDirection(report, regionId, direction);
  if (paths.length === 0) notes.push(direction === 'backward' ? '该区域在窗口起点，没有更早来路' : '该区域在窗口末端，没有更晚去向');
  return {
    start: { time: region.time, timeIndex: region.timeIndex, regionId },
    direction, paths, candidates, ambiguous, notes,
  };
}

export type RegionSelector =
  | { kind: 'id'; id: string }
  | { kind: 'cell'; index: number }
  | { kind: 'coordinate'; x: number; y: number };

export function resolveRegion(report: LineageReport, selector: RegionSelector): { region: RegionRecord; resolvedBy: QueryResult['resolvedBy'] } {
  const all = report.frames.flatMap(f => f.regions);
  if (selector.kind === 'id') {
    const region = all.find(r => r.id === selector.id);
    if (!region) throw new Error('lineage-query · 没有区域编号 ' + selector.id + '；可用 lineage-list / show 查看编号');
    return { region, resolvedBy: 'id' };
  }
  if (selector.kind === 'cell') {
    const region = all.find(r => r.indices.includes(selector.index));
    if (!region) throw new Error('lineage-query · 格点偏移 ' + selector.index + ' 不属于任何冷区');
    return { region, resolvedBy: 'cell' };
  }
  const { grid } = report;
  const col = Math.round((selector.x - grid.x) / grid.dx);
  const row = Math.round((selector.y - grid.y) / grid.dy);
  const index = row * grid.columns + col;
  const exact = all.find(r => r.indices.includes(index));
  if (exact) return { region: exact, resolvedBy: 'coordinate' };
  // 退而求其次：距区域任一格点最近者。
  let best: RegionRecord | null = null;
  let bestDistance = Infinity;
  for (const region of all) {
    for (const i of region.indices) {
      const x = grid.x + (i % grid.columns) * grid.dx;
      const y = grid.y + Math.floor(i / grid.columns) * grid.dy;
      const d = Math.hypot(x - selector.x, y - selector.y);
      if (d < bestDistance) {
        bestDistance = d;
        best = region;
      }
    }
  }
  if (!best) throw new Error('lineage-query · 资料中没有任何区域');
  return { region: best, resolvedBy: 'coordinate' };
}

export function queryRegion(report: LineageReport, time: string | undefined, selector: RegionSelector): QueryResult {
  let region: RegionRecord;
  let resolvedBy: QueryResult['resolvedBy'];
  if (selector.kind === 'id') {
    const found = resolveRegion(report, selector);
    region = found.region;
    resolvedBy = found.resolvedBy;
    if (time && region.time !== time) {
      throw new Error(`lineage-query · 区域 ${selector.id} 属于 ${region.time}，与指定时刻 ${time} 不符`);
    }
  } else {
    // 坐标/格点选择可限定时刻：构造仅保留该时刻区域的视图。
    const scopedReport = time
      ? { ...report, frames: report.frames.map(f => f.time === time ? f : { ...f, regions: [] }) }
      : report;
    const found = resolveRegion(scopedReport, selector);
    region = found.region;
    resolvedBy = found.resolvedBy;
  }

  const backward = traceRegion(report, region.time, region.id, 'backward');
  const forward = traceRegion(report, region.time, region.id, 'forward');
  const optimalChoices = [...report.boundaries, ...report.gapBoundaries]
    .filter(b => b.links.some(l => l.from === region.id || l.to === region.id));
  const ambiguous = backward.ambiguous || forward.ambiguous;

  const interpretations: string[] = [];
  const rels = new Set<RelationKind>();
  for (const path of [...backward.paths, ...forward.paths]) for (const r of path.relations) rels.add(r);
  if (rels.has('split')) interpretations.push('来路中包含分裂');
  if (rels.has('merge')) interpretations.push('来路中包含后续汇合');
  if (rels.has('unconfirmed')) interpretations.push('存在证据缺口，关联无法确认');
  const birth = report.ledger.birthAudits.some(b => b.regionId === region.id);
  if (birth) interpretations.push('该区域在本序列中为真实新生（无任何更早格点来路）');
  if (interpretations.length === 0) interpretations.push('沿相邻时刻继续');
  if (backward.ambiguous || forward.ambiguous) interpretations.push('存在同分最优匹配，答案不唯一');

  return {
    time: region.time,
    region,
    resolvedBy,
    ambiguous,
    backward,
    forward,
    optimalChoices,
    interpretation: `${region.id}（${region.time}，${region.cells} 格）：${interpretations.join('；')}。`,
  };
}

/** 供测试与复用：在给定候选上直接跑一次最优匹配枚举。 */
export function matchingTieReport(links: LinkRecord[], leftIds: string[], rightIds: string[], options: Parameters<typeof enumerateOptimalMatchings>[3]) {
  return enumerateOptimalMatchings(links, leftIds, rightIds, options);
}
