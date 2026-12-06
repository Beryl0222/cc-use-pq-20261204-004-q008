
import type { BoundaryReport, CellLedger, CellTrajectory, FrameRecord, GraphEdge, MergeAudit, RegionRecord } from './types.js';

/**
 * 格点级来路台账。
 * 网格下标固定，因此同一个格点在相邻时刻都属于冷区，就是最硬的传递证据。
 * 台账按“格点轨迹”记账：一个原区域中的同一部分（格点）无论经历分裂还是汇合，
 * 其最早来源只记录一次，不会在两支或汇合区被重复计为新生。
 */
export function buildLedger(frames: FrameRecord[], edges: GraphEdge[], boundaries: BoundaryReport[]): CellLedger {
  const byCell = new Map<number, { time: number; region: string }[]>();
  const regionById = new Map<string, RegionRecord>();
  for (const frame of frames) {
    for (const region of frame.regions) {
      regionById.set(region.id, region);
      for (const cell of region.indices) {
        const list = byCell.get(cell) ?? [];
        list.push({ time: frame.timeIndex, region: region.id });
        byCell.set(cell, list);
      }
    }
  }

  const trajectories: CellTrajectory[] = [...byCell.entries()].map(([cell, occurrences]) => {
    occurrences.sort((a, b) => a.time - b.time);
    const times = occurrences.map(o => o.time);
    const regions: Record<number, string> = {};
    for (const o of occurrences) regions[o.time] = o.region;
    const gapSteps: number[] = [];
    for (let i = 1; i < times.length; i++) {
      if (times[i] !== times[i - 1] + 1) gapSteps.push(times[i - 1]);
    }
    return {
      cell,
      times,
      regions,
      originTime: times[0],
      originRegion: occurrences[0].region,
      continuous: gapSteps.length === 0,
      gapSteps,
    };
  }).sort((a, b) => a.cell - b.cell);

  const originOfCellAt = (cell: number): { time: number; region: string } => {
    const traj = trajectories.find(t => t.cell === cell);
    if (traj) return { time: traj.originTime, region: traj.originRegion };
    return { time: -1, region: 'unknown' };
  };

  // 汇合审计：对每个有 >=2 条规范入边的区域，核算重叠格点的来源与重复声称。
  const incoming = new Map<string, GraphEdge[]>();
  for (const edge of edges) {
    if (edge.acrossGap) continue; // 跨缺测桥接不参与汇合去重核算
    const list = incoming.get(edge.to) ?? [];
    list.push(edge);
    incoming.set(edge.to, list);
  }

  const mergeAudits: MergeAudit[] = [];
  for (const [regionId, inEdges] of incoming) {
    if (inEdges.length < 2) continue;
    const target = regionById.get(regionId);
    if (!target) continue;
    const boundary = boundaries.find(b => b.step === inEdges[0].step && b.adjacent);
    const linkById = new Map(boundary?.links.map(l => [l.id, l]) ?? []);
    const incomingAudit = inEdges.map(edge => {
      const link = linkById.get(edge.linkId);
      const indices = link?.overlapIndices ?? [];
      const origins: Record<string, number> = {};
      for (const cell of indices) {
        const origin = originOfCellAt(cell);
        origins[origin.region] = (origins[origin.region] ?? 0) + 1;
      }
      return { from: edge.from, overlapCells: indices.length, indices, origins };
    });
    const union = new Set<number>();
    const claimCount = new Map<number, number>();
    for (const item of incomingAudit) {
      for (const cell of item.indices) {
        union.add(cell);
        claimCount.set(cell, (claimCount.get(cell) ?? 0) + 1);
      }
    }
    const doubleClaimed = [...claimCount.values()].filter(n => n > 1).length;
    const sourceSet = new Set(inEdges.map(e => e.from));
    const sourceCells = new Set<number>();
    for (const fromId of sourceSet) {
      const source = regionById.get(fromId);
      source?.indices.forEach(i => sourceCells.add(i));
    }
    const newCells = target.indices.filter(i => !sourceCells.has(i)).length;
    const originBreakdown: Record<string, number> = {};
    for (const item of incomingAudit) {
      for (const [origin, count] of Object.entries(item.origins)) {
        originBreakdown[origin] = (originBreakdown[origin] ?? 0) + count;
      }
    }
    const originText = Object.entries(originBreakdown)
      .map(([id, n]) => `${id} ${n} 格`).join('、');
    const note = `汇合区 ${regionId} 共 ${target.cells} 格；与 ${inEdges.length} 个来源的重叠并集 ${union.size} 格（重叠量是格点证据而非新增面积），`
      + `其中可沿分裂前轨迹追溯到原区域的部分按原来源只计一次${originText ? `（来源：${originText}）` : ''}；`
      + `被多条入边重复声称 ${doubleClaimed} 格；汇合时新进入冷区 ${newCells} 格。`;
    mergeAudits.push({
      timeIndex: target.timeIndex,
      regionId,
      incoming: incomingAudit,
      uniqueInheritedCells: union.size,
      doubleClaimedCells: doubleClaimed,
      newCells,
      originBreakdown,
      note,
    });
  }
  mergeAudits.sort((a, b) => a.timeIndex - b.timeIndex || a.regionId.localeCompare(b.regionId));

  // 出生审计与区域格点收支。
  const hasIncoming = new Set(edges.map(e => e.to));
  const birthAudits: CellLedger['birthAudits'] = [];
  const regionCellAccount: CellLedger['regionCellAccount'] = {};
  for (const frame of frames) {
    for (const region of frame.regions) {
      let inherited = 0;
      for (const cell of region.indices) {
        const traj = trajectories.find(t => t.cell === cell);
        if (traj && traj.originTime < region.timeIndex) inherited++;
      }
      const fresh = region.cells - inherited;
      regionCellAccount[region.id] = { cells: region.cells, inherited, fresh };
      // 窗口第一帧的区域没有更早数据，属于既存来路，不计新生。
      if (region.timeIndex > 0 && !hasIncoming.has(region.id)) {
        birthAudits.push({ timeIndex: region.timeIndex, regionId: region.id, newCells: fresh, inheritedCells: inherited });
      }
    }
  }
  birthAudits.sort((a, b) => a.timeIndex - b.timeIndex || a.regionId.localeCompare(b.regionId));

  return { trajectories, mergeAudits, birthAudits, regionCellAccount };
}
