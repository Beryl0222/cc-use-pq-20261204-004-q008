// 区域来路追查（region lineage）的核心类型与默认选项。
// 所有时间均为精确到秒的 UTC 字符串；坐标沿用资料栅格的同一投影平面，单位公里。

export const LINEAGE_VERSION = '1.0.0';

/** 关系分类：继续 / 分裂 / 合并 / 无法确认，外加生命周期端点 新生 / 消失。 */
export type RelationKind =
  | 'continue'
  | 'split'
  | 'merge'
  | 'unconfirmed'
  | 'birth'
  | 'death';

/** 单条关联证据的可信等级。 */
export type LinkGrade = 'strong' | 'supported' | 'tentative' | 'weak';

/** 格点冷区证据等级：confirmed 为置信上界仍低于阈值；possible 为仅温度达标、不确定性未排除。 */
export type CellGrade = 'confirmed' | 'possible';

export interface LineageWeights {
  overlap: number;
  edge: number;
  position: number;
  station: number;
  certainty: number;
}

export interface LineageOptions {
  /** 冷区判定温度阈值（℃）：估计温度不高于该值的格点进入冷区掩膜。 */
  coldThresholdC: number;
  /** 单时刻温度不确定性的倍数，用于把格点分为 confirmed / possible。 */
  z: number;
  /** 区域最少格点数，小于该值的连通块丢弃。 */
  minimumCells: number;
  /** 连通性：false 为四邻接（共边），true 为八邻接（含对角）。 */
  diagonal: boolean;
  /** 值班员给出的单时段允许移动范围（公里）；只是位置闸门，不是合并依据。 */
  maxMoveKm: number;
  /** 候选关联进入规范图的最低综合分。 */
  linkScoreFloor: number;
  /** 单个区域在一个时段内最多保留的关联数（防止噪声全连）。 */
  maxDegree: number;
  /** 判定缺测站点是否影响某片足迹时的搜索半径（公里）。 */
  gapRadiusKm: number;
  /** 跨缺测帧桥接时最多跳过的时刻数。 */
  maxGapFrames: number;
  /** 同分判定容差（浮点）。 */
  tieEps: number;
  weights: LineageWeights;
}

export const DEFAULT_LINEAGE_OPTIONS: LineageOptions = {
  coldThresholdC: 5,
  z: 1,
  minimumCells: 3,
  diagonal: false,
  maxMoveKm: 20,
  linkScoreFloor: 0.25,
  maxDegree: 3,
  gapRadiusKm: 15,
  maxGapFrames: 2,
  tieEps: 1e-9,
  weights: { overlap: 0.34, edge: 0.2, position: 0.16, station: 0.16, certainty: 0.14 },
};

export function resolveOptions(input: Partial<LineageOptions> = {}): LineageOptions {
  const w = { ...DEFAULT_LINEAGE_OPTIONS.weights, ...(input.weights ?? {}) };
  const sum = w.overlap + w.edge + w.position + w.station + w.certainty;
  if (Math.abs(sum - 1) > 1e-6) {
    throw new Error('lineage options · 证据权重之和必须为 1，当前为 ' + sum.toFixed(4));
  }
  return { ...DEFAULT_LINEAGE_OPTIONS, ...input, weights: w };
}

export interface PointKm {
  x: number;
  y: number;
}

export interface RegionRecord {
  /** 全局唯一编号：`<时刻序号>-R<序号>`，序号按格点位置确定性排序。 */
  id: string;
  time: string;
  timeIndex: number;
  ordinal: number;
  cells: number;
  confirmedCells: number;
  possibleCells: number;
  /** 区域内全部格点偏移（grid 行优先下标）。 */
  indices: number[];
  /** 与 indices 同序的证据等级。 */
  grades: CellGrade[];
  bbox: { minCol: number; maxCol: number; minRow: number; maxRow: number };
  centroid: PointKm;
  meanTemperature: number;
  minTemperature: number;
  /** 区域格点贡献站并集。 */
  stations: string[];
  /** 每个站点参与了多少个区域格点的插值。 */
  stationCells: Record<string, number>;
  /** 该时刻缺测、且坐标落在区域足迹 gapRadius 内的站点。 */
  missingWithin: string[];
  /** 区域整体证据等级。 */
  support: 'confirmed' | 'partial' | 'tentative';
}

export interface FrameRecord {
  time: string;
  timeIndex: number;
  surfaceHash: string;
  missingStations: string[];
  counts: Record<string, number>;
  regions: RegionRecord[];
}

export interface ScoreParts {
  overlap: number;
  edge: number;
  position: number;
  station: number;
  certainty: number;
}

export interface LinkRecord {
  id: string;
  step: number;
  fromTime: string;
  toTime: string;
  from: string;
  to: string;
  /** 是否跨越了缺测时刻的桥接边。 */
  acrossGap: boolean;
  /** 跨越的中间时刻序号。 */
  gapTimeIndices: number[];
  /** 是否通过值班员移动范围闸门。 */
  feasible: boolean;
  /** 是否进入规范来路图。 */
  selected: boolean;
  grade: LinkGrade;
  score: number;
  parts: ScoreParts;
  overlapCells: number;
  /** 实际共同为冷区的格点（传递的格点证据）。 */
  overlapIndices: number[];
  overlapFromRatio: number;
  overlapToRatio: number;
  /** 两掩膜共边邻接对数（边缘证据）。 */
  boundaryContacts: number;
  minCellDistanceKm: number;
  centroidDistanceKm: number;
  moveBudgetKm: number;
  /** 两个时刻都参与了同一重叠格点插值的站点（实际支持传递的站点）。 */
  cellSupportedStations: string[];
  /** 两区域贡献站并集的交集（较粗的站点证据）。 */
  sharedStations: string[];
  /** 站点 -> 该站在多少个重叠格点上两时刻均参与。 */
  stationOverlapCells: Record<string, number>;
  confirmedOverlapCells: number;
  possibleOverlapCells: number;
  /** 端点时刻或缺测帧中与足迹相关的缺测站点。 */
  missingStations: string[];
  /** 缺测帧足迹内各表面状态的格点数。 */
  gapCellStates?: Record<string, number>;
  reasons: string[];
  gaps: string[];
}

export interface MatchAssignment {
  from: string;
  to: string;
  linkId: string;
  score: number;
}

export interface OptimalMatching {
  score: number;
  assignment: MatchAssignment[];
}

export interface RelationEvent {
  kind: RelationKind;
  segment: number;
  fromTime: string;
  toTime: string;
  /** 涉及的区域编号（分裂时为父+子，合并时为父+子）。 */
  actors: string[];
  links: string[];
  confidence: LinkGrade;
  detail: string;
}

export interface BoundaryReport {
  step: number;
  fromTime: string;
  toTime: string;
  adjacent: boolean;
  links: LinkRecord[];
  selectedLinkIds: string[];
  events: RelationEvent[];
  /** 枚举得到的全部最优（总分相同）一一匹配。 */
  optimalMatchings: OptimalMatching[];
  optimalScore: number;
  /** 存在多个同分最优匹配时为 true：不得把任一匹配当作唯一答案。 */
  ambiguous: boolean;
  optimalCount: number;
  /** 最优匹配枚举是否因数量上限被截断。 */
  truncated: boolean;
}

export interface CellTrajectory {
  cell: number;
  times: number[];
  regions: Record<number, string>;
  originTime: number;
  originRegion: string;
  /** 相邻在窗时刻是否都为冷（无中断）。 */
  continuous: boolean;
  gapSteps: number[];
}

export interface MergeInheritance {
  from: string;
  overlapCells: number;
  indices: number[];
  /** 重叠格点沿格点轨迹追溯到的最早区域编号 -> 格点数。 */
  origins: Record<string, number>;
}

export interface MergeAudit {
  timeIndex: number;
  regionId: string;
  incoming: MergeInheritance[];
  /** 各汇入支重叠格点的并集（去重后）。 */
  uniqueInheritedCells: number;
  /** 同时被两条以上汇入边重叠声称的格点数（同一时刻不同区域本应为 0）。 */
  doubleClaimedCells: number;
  /** 汇合区内不属于任一直接来源区域的新格点。 */
  newCells: number;
  originBreakdown: Record<string, number>;
  note: string;
}

export interface BirthAudit {
  timeIndex: number;
  regionId: string;
  newCells: number;
  inheritedCells: number;
}

export interface CellLedger {
  trajectories: CellTrajectory[];
  mergeAudits: MergeAudit[];
  birthAudits: BirthAudit[];
  /** 每个区域：格点数 / 可追溯到更早时刻的格点数 / 当刻新进入格点数。 */
  regionCellAccount: Record<string, { cells: number; inherited: number; fresh: number }>;
}

export interface GraphEdge {
  id: string;
  step: number;
  fromTime: string;
  toTime: string;
  from: string;
  to: string;
  relation: RelationKind;
  acrossGap: boolean;
  grade: LinkGrade;
  score: number;
  overlapCells: number;
  linkId: string;
}

export interface LineageComponent {
  id: string;
  /** 连通分量内全部区域编号（无向图连通：分裂后再汇合仍属同一条来路）。 */
  regionIds: string[];
  timeFrom: string;
  timeTo: string;
  timeIndexSpan: [number, number];
  kinds: RelationKind[];
  /** 窗口内最早的区域编号（可能多个，如窗口起点已有多块）。 */
  originRegionIds: string[];
}

export interface LineageReport {
  version: 1;
  kind: 'region-lineage';
  toolVersion: string;
  datasetId: string;
  dataHash: string;
  profileId: string;
  modelHash: string;
  grid: LineageGrid;
  options: LineageOptions;
  times: string[];
  frames: FrameRecord[];
  boundaries: BoundaryReport[];
  /** 跨缺测帧的桥接边界（也在 boundaries 中，adjacent=false）。 */
  gapBoundaries: BoundaryReport[];
  graph: { nodes: string[]; edges: GraphEdge[] };
  /** 规范图的无向连通分量：一条完整来路（含分裂与汇合）只占一个分量。 */
  components: LineageComponent[];
  events: RelationEvent[];
  ledger: CellLedger;
  summary: {
    regions: number;
    links: number;
    selectedLinks: number;
    relations: Record<RelationKind, number>;
    ambiguousBoundaries: number;
    gapBridges: number;
  };
  createdAt: string;
}

export interface LineageGrid {
  x: number;
  y: number;
  columns: number;
  rows: number;
  dx: number;
  dy: number;
  terrain: (number | null)[];
}

export interface TracePath {
  regionIds: string[];
  times: string[];
  hops: GraphEdge[];
  relations: RelationKind[];
}

export interface TraceResult {
  start: { time: string; timeIndex: number; regionId: string };
  direction: 'backward' | 'forward' | 'both';
  paths: TracePath[];
  /** 起点相邻边界上的全部候选（含未选中与同分替代）。 */
  candidates: LinkRecord[];
  ambiguous: boolean;
  notes: string[];
}

export interface QueryResult {
  time: string;
  region: RegionRecord;
  resolvedBy: 'id' | 'cell' | 'coordinate';
  /** 起点所在任一边界存在同分最优匹配。 */
  ambiguous: boolean;
  backward: TraceResult | null;
  forward: TraceResult | null;
  /** 该区域所在边界的最优匹配枚举（任一方向）。 */
  optimalChoices: BoundaryReport[];
  interpretation: string;
}
