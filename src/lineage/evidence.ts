
import type { Grid } from '../data/contract.js';
import { cellXY } from './regions.js';
import type {
  BoundaryReport,
  LinkGrade,
  LinkRecord,
  LineageOptions,
  OptimalMatching,
  RegionRecord,
  ScoreParts,
} from './types.js';

export interface CellStationIndex {
  get(cell: number): readonly string[] | undefined;
}

export function mapCellStations(surface: { values: ({ stations: string[] } | null)[] }): CellStationIndex {
  const map = new Map<number, string[]>();
  surface.values.forEach((preview, i) => {
    if (preview) map.set(i, preview.stations);
  });
  return { get: cell => map.get(cell) };
}

function clamp01(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** 两掩膜之间的共边邻接对数（四邻接）。 */
export function boundaryContacts(a: RegionRecord, b: RegionRecord, columns: number, rows: number, diagonal: boolean): number {
  const setB = new Set(b.indices);
  let contacts = 0;
  for (const index of a.indices) {
    const col = index % columns;
    const row = Math.floor(index / columns);
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dc === 0 && dr === 0) continue;
        if (!diagonal && dc !== 0 && dr !== 0) continue;
        const c = col + dc;
        const r = row + dr;
        if (c < 0 || r < 0 || c >= columns || r >= rows) continue;
        if (setB.has(r * columns + c)) contacts++;
      }
    }
  }
  return contacts;
}

function minCellDistance(a: RegionRecord, b: RegionRecord, grid: Grid): number {
  if (a.indices.some(i => b.indices.includes(i))) return 0;
  let best = Infinity;
  for (const ia of a.indices) {
    const pa = cellXY(grid, ia);
    for (const ib of b.indices) {
      const pb = cellXY(grid, ib);
      const d = Math.hypot(pa.x - pb.x, pa.y - pb.y);
      if (d < best) best = d;
    }
  }
  return best;
}

export interface LinkContext {
  grid: Grid;
  options: LineageOptions;
  step: number;
  fromTime: string;
  toTime: string;
  acrossGap?: boolean;
  gapTimeIndices?: number[];
  fromCellStations?: CellStationIndex;
  toCellStations?: CellStationIndex;
  /** 端点帧缺测站点中与足迹相关者（由 track 层计算）。 */
  endpointMissing?: string[];
}

/**
 * 计算两个时刻区域之间的全部来路证据。
 * 分数是可解释分量的加权和；移动范围只做可行性闸门，绝不因距离近而把两个区域合并。
 */
export function computeLink(a: RegionRecord, b: RegionRecord, ctx: LinkContext): LinkRecord {
  const { grid, options } = ctx;
  const setA = new Set(a.indices);
  const overlapIndices = b.indices.filter(i => setA.has(i)).sort((x, y) => x - y);
  const overlapCells = overlapIndices.length;
  const overlapFromRatio = overlapCells / a.cells;
  const overlapToRatio = overlapCells / b.cells;

  const contacts = boundaryContacts(a, b, grid.columns, grid.rows, options.diagonal);
  const minDistance = minCellDistance(a, b, grid);
  const centroidDistance = Math.hypot(a.centroid.x - b.centroid.x, a.centroid.y - b.centroid.y);
  // 值班员给定的移动范围约束的是区域代表位置（质心）的位移。
  const feasible = centroidDistance <= options.maxMoveKm + 1e-9;

  // 站点传递证据：优先统计“同一重叠格点在两个时刻都由某站参与插值”。
  const stationOverlapCells: Record<string, number> = {};
  const preciseStations = new Set<string>();
  let confirmedBoth = 0;
  const gradeA = new Map(a.indices.map((i, k) => [i, a.grades[k]]));
  const gradeB = new Map(b.indices.map((i, k) => [i, b.grades[k]]));
  for (const cell of overlapIndices) {
    if (gradeA.get(cell) === 'confirmed' && gradeB.get(cell) === 'confirmed') confirmedBoth++;
    const sa = ctx.fromCellStations?.get(cell);
    const sb = ctx.toCellStations?.get(cell);
    if (sa && sb) {
      const common = sa.filter(id => sb.includes(id));
      for (const id of common) {
        stationOverlapCells[id] = (stationOverlapCells[id] ?? 0) + 1;
        preciseStations.add(id);
      }
    }
  }
  const sharedStations = a.stations.filter(id => b.stations.includes(id)).sort();
  const cellSupportedStations = [...preciseStations].sort();

  const overlapPart = overlapCells === 0 ? 0 : clamp01(overlapCells / Math.min(a.cells, b.cells));
  const edgePart = clamp01(contacts / Math.max(1, Math.min(a.cells, b.cells)));
  const positionPart = feasible ? clamp01(1 - centroidDistance / options.maxMoveKm) : 0;
  const stationPart = cellSupportedStations.length > 0
    ? clamp01(cellSupportedStations.length / 3)
    : clamp01(sharedStations.length / 6) * 0.6;
  const certaintyPart = overlapCells > 0
    ? confirmedBoth / overlapCells
    : (a.confirmedCells / a.cells + b.confirmedCells / b.cells) / 2;

  const parts: ScoreParts = {
    overlap: overlapPart,
    edge: edgePart,
    position: positionPart,
    station: stationPart,
    certainty: certaintyPart,
  };
  const w = options.weights;
  const score = w.overlap * parts.overlap + w.edge * parts.edge + w.position * parts.position
    + w.station * parts.station + w.certainty * parts.certainty;

  const possibleOverlapCells = overlapCells - confirmedBoth;
  const missingStations = [...new Set(ctx.endpointMissing ?? [])].sort();
  const gaps: string[] = [];
  if (ctx.acrossGap) {
    gaps.push(`跨越缺测时刻 ${ctx.gapTimeIndices?.map(i => `T${i}`).join('、') ?? ''}，中间帧没有该区域的直接观测`);
  }
  if (missingStations.length) {
    gaps.push(`相关缺测站点：${missingStations.join('、')}（缺测时刻不能据此判定冷区消失）`);
  }
  if (possibleOverlapCells > 0) {
    gaps.push(`${possibleOverlapCells} 个重叠格点至少在一个时刻仅为 possible 冷证据，关联保留但降级`);
  }

  const reasons: string[] = [];
  if (overlapCells > 0) {
    reasons.push(`格点重叠 ${overlapCells} 个（占来源 ${(overlapFromRatio * 100).toFixed(0)}%、去向 ${(overlapToRatio * 100).toFixed(0)}%）`);
  }
  if (contacts > 0) {
    reasons.push(`掩膜共边接触 ${contacts} 对`);
  }
  reasons.push(`质心位移 ${centroidDistance.toFixed(1)} km / 允许 ${options.maxMoveKm} km`);
  if (cellSupportedStations.length) {
    reasons.push(`共同格点支持站 ${cellSupportedStations.join('、')}`);
  } else if (sharedStations.length) {
    reasons.push(`贡献站并集交集 ${sharedStations.length} 个（无同格点双重支持）`);
  }
  if (!overlapCells && contacts === 0) {
    reasons.push('无格点重叠与共边接触：仅位置接近，不能作为同一冷区传递的充分证据');
  }

  let grade: LinkGrade = 'weak';
  if (overlapCells >= 3 && certaintyPart >= 0.8 && cellSupportedStations.length >= 1 && feasible) {
    grade = 'strong';
  } else if ((overlapCells >= 1 || contacts >= 2) && score >= options.linkScoreFloor && feasible) {
    grade = 'supported';
  } else if ((overlapCells >= 1 || contacts >= 1 || cellSupportedStations.length >= 2) && feasible) {
    grade = 'tentative';
  } else if (feasible && score >= options.linkScoreFloor) {
    grade = 'tentative';
  }

  return {
    id: `${ctx.step}:${a.id}->${b.id}`,
    step: ctx.step,
    fromTime: ctx.fromTime,
    toTime: ctx.toTime,
    from: a.id,
    to: b.id,
    acrossGap: !!ctx.acrossGap,
    gapTimeIndices: ctx.gapTimeIndices ?? [],
    feasible,
    selected: false,
    grade,
    score,
    parts,
    overlapCells,
    overlapIndices,
    overlapFromRatio,
    overlapToRatio,
    boundaryContacts: contacts,
    minCellDistanceKm: minDistance,
    centroidDistanceKm: centroidDistance,
    moveBudgetKm: options.maxMoveKm,
    cellSupportedStations,
    sharedStations,
    stationOverlapCells,
    confirmedOverlapCells: confirmedBoth,
    possibleOverlapCells,
    missingStations,
    reasons,
    gaps,
  };
}

/** 关联是否具备实质证据通道（纯距离/质心接近不算）。 */
export function isSubstantive(link: LinkRecord): boolean {
  return link.overlapCells > 0 || link.boundaryContacts > 0 || link.cellSupportedStations.length >= 2;
}

/** 可进入一一最优匹配枚举与规范图选择的关联。 */
export function isMatchable(link: LinkRecord, floor: number): boolean {
  return link.feasible && isSubstantive(link) && link.score >= floor;
}

interface DfsState {
  leftIds: string[];
  rightIds: string[];
  linksByPair: Map<string, LinkRecord>;
  adjacency: Map<string, LinkRecord[]>;
  eps: number;
}

/**
 * 枚举一个时段内全部“最优一一匹配”（允许任一区域不匹配）。
 * 分裂/合并由规范图的多连边表达；本枚举专门回答“最优全匹配是否唯一”。
 * 所有总分与最大值相差不超过 tieEps 的匹配都会返回，绝不任意取第一个。
 */
export function enumerateOptimalMatchings(
  links: LinkRecord[],
  leftIds: string[],
  rightIds: string[],
  options: LineageOptions,
  maxSolutions = 32,
): { matchings: OptimalMatching[]; bestScore: number; count: number; truncated: boolean; ambiguous: boolean } {
  const eligible = links.filter(l => isMatchable(l, options.linkScoreFloor));
  const adjacency = new Map<string, LinkRecord[]>();
  for (const id of leftIds) adjacency.set(id, []);
  for (const link of eligible) {
    if (!adjacency.has(link.from)) adjacency.set(link.from, []);
    adjacency.get(link.from)!.push(link);
  }
  for (const list of adjacency.values()) {
    list.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  }
  const state: DfsState = {
    leftIds: [...leftIds].sort(),
    rightIds: [...rightIds],
    linksByPair: new Map(eligible.map(l => [`${l.from}->${l.to}`, l])),
    adjacency,
    eps: options.tieEps,
  };

  let bestScore = -Infinity;
  let solutions: OptimalMatching[] = [];
  let totalOptimal = 0;
  let truncated = false;

  const consider = (assignment: OptimalMatching['assignment'], score: number) => {
    if (score > bestScore + state.eps) {
      bestScore = score;
      solutions = [{ score, assignment }];
      totalOptimal = 1;
      truncated = false;
    } else if (Math.abs(score - bestScore) <= state.eps) {
      totalOptimal++;
      if (solutions.length < maxSolutions) {
        solutions.push({ score: bestScore, assignment });
      } else {
        truncated = true;
      }
    }
  };

  const usedRight = new Set<string>();
  const current: OptimalMatching['assignment'] = [];
  const dfs = (depth: number, score: number): void => {
    if (depth === state.leftIds.length) {
      consider(current.map(item => ({ ...item })), score);
      return;
    }
    const left = state.leftIds[depth];
    // 该左侧区域不匹配。
    dfs(depth + 1, score);
    for (const link of adjacency.get(left) ?? []) {
      if (usedRight.has(link.to)) continue;
      usedRight.add(link.to);
      current.push({ from: link.from, to: link.to, linkId: link.id, score: link.score });
      dfs(depth + 1, score + link.score);
      current.pop();
      usedRight.delete(link.to);
    }
  };
  dfs(0, 0);

  return {
    matchings: solutions.sort((a, b) => b.score - a.score),
    bestScore: Number.isFinite(bestScore) ? bestScore : 0,
    count: totalOptimal,
    truncated,
    ambiguous: totalOptimal >= 2,
  };
}

/** 构造一个边界报告（links 已计算、selected 已标记后调用枚举）。 */
export function buildBoundaryReport(params: {
  step: number;
  fromTime: string;
  toTime: string;
  adjacent: boolean;
  links: LinkRecord[];
  fromIds: string[];
  toIds: string[];
  options: LineageOptions;
  events: BoundaryReport['events'];
}): BoundaryReport {
  const matching = enumerateOptimalMatchings(params.links, params.fromIds, params.toIds, params.options);
  return {
    step: params.step,
    fromTime: params.fromTime,
    toTime: params.toTime,
    adjacent: params.adjacent,
    links: params.links.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)),
    selectedLinkIds: params.links.filter(l => l.selected).map(l => l.id).sort(),
    events: params.events,
    optimalMatchings: matching.matchings,
    optimalScore: matching.bestScore,
    ambiguous: matching.ambiguous,
    optimalCount: matching.count,
    truncated: matching.truncated,
  };
}
