
import type { Dataset, Model, Station } from '../data/contract.js';
import type { LineageOptions } from './types.js';

/**
 * 值班台多时次合成场景（确定性，无随机数）。
 *
 * 地理与剧情：
 *  - V：谷口冷区。T0 为单一冷团；T1 进入分叉谷口；T2 沿西/东两支分裂（镜像对称，
 *    两支证据同分，最优一一匹配有两个同分解，但规范图判为 split）；T3/T4 两支北移；
 *    T5 在谷中重新汇合（merge，重叠格点不重复记账）。
 *  - P：另一侧远盆地冷片。T0..T2 正常；T3 关键站 P1 失联（v1 资料为 missing），
 *    插值支持不足导致图上看不到；T4 P1 恢复、冷片在同一位置重现。v1 只能判
 *    “跨缺测无法确认”；v2 补回 P1 的 T3 实测后链上 P3；v3 再补入加密站 PX，证据升级。
 *  - N：T5 在东北高原真实新生的冷区（N1 等站此前偏暖、T5 骤冷），与 V/P 均无格点来路。
 */

export const SCENARIO_TIMES = [
  '2026-12-04T00:00:00Z',
  '2026-12-04T06:00:00Z',
  '2026-12-04T12:00:00Z',
  '2026-12-04T18:00:00Z',
  '2026-12-05T00:00:00Z',
  '2026-12-05T06:00:00Z',
];

export const GRID = {
  x: 0, y: 0, columns: 44, rows: 30, dx: 2.5, dy: 2.5,
};

const LAPSE = -6.5;
const REF_ELEV = 200;
const BASE_TEMP = [12.5, 12.0, 11.2, 10.6, 10.0, 9.4];
const CELL_KERNEL_SIGMA = 0.75;

type Cell = [number, number]; // [col, row]  lattice 坐标，世界坐标 = (c*dx, r*dy)

function rect(c0: number, c1: number, r0: number, r1: number): Cell[] {
  const out: Cell[] = [];
  for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push([c, r]);
  return out;
}

function mirrorAxis14(cells: Cell[]): Cell[] {
  return cells.map(([c, r]) => [28 - c, r] as Cell).sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

export interface RoleFrameTruth {
  timeIndex: number;
  cells: Cell[];
  amp?: number;
}

export interface RoleTruth {
  role: 'V' | 'VE' | 'P' | 'N';
  name: string;
  frames: RoleFrameTruth[];
}

// 各角色在每个时刻设计的冷格集合（真值，供验收按格点重叠核对引擎结论）。
const V_FRAMES: RoleFrameTruth[] = [
  { timeIndex: 0, cells: rect(11, 17, 9, 13) },                 // V0 谷口单一冷团（对称）
  { timeIndex: 1, cells: [
    ...rect(12, 16, 10, 15),                                    // 谷口主干
    ...rect(7, 12, 16, 19),                                     // 已覆盖西支未来位置
    ...rect(16, 21, 16, 19),                                    // 已覆盖东支未来位置
  ] },                                                           // V1 一个 Y 形连续区
  { timeIndex: 2, cells: rect(7, 12, 16, 19) },                 // VW2（西支，与 V1 西块完全重合）
  { timeIndex: 3, cells: rect(6, 11, 17, 20) },                 // VW3
  { timeIndex: 4, cells: rect(5, 10, 18, 21) },                 // VW4
  { timeIndex: 5, cells: [
    ...rect(6, 11, 20, 23),
    ...rect(17, 22, 20, 23),
    ...rect(10, 18, 20, 23),
  ] },                                                           // VM5 汇合（宽冷桥）
];
const VE_FRAMES: RoleFrameTruth[] = [
  { timeIndex: 0, cells: [] },
  { timeIndex: 1, cells: [] },
  { timeIndex: 2, cells: mirrorAxis14(rect(7, 12, 16, 19)) },  // VE2
  { timeIndex: 3, cells: mirrorAxis14(rect(6, 11, 17, 20)) },  // VE3
  { timeIndex: 4, cells: mirrorAxis14(rect(5, 10, 18, 21)) },   // VE4
  { timeIndex: 5, cells: [] },                                   // 已并入 VM5
];
const P_FRAMES: RoleFrameTruth[] = [
  { timeIndex: 0, cells: rect(35, 39, 7, 9) },
  { timeIndex: 1, cells: rect(35, 39, 8, 10) },
  { timeIndex: 2, cells: rect(35, 39, 8, 10) },
  { timeIndex: 3, cells: rect(35, 39, 9, 11) },                 // 真值仍在；v1 缺站看不到
  { timeIndex: 4, cells: rect(35, 39, 8, 10) },
  { timeIndex: 5, cells: rect(36, 40, 8, 10) },
];
const N_FRAMES: RoleFrameTruth[] = [
  ...[0, 1, 2, 3, 4].map(timeIndex => ({ timeIndex, cells: [] as Cell[] })),
  { timeIndex: 5, cells: rect(28, 32, 23, 25), amp: 11 },        // 真实新生
];

export const SCENARIO_TRUTH: RoleTruth[] = [
  { role: 'V', name: '谷口主冷区（分裂再汇合）', frames: V_FRAMES },
  { role: 'VE', name: '谷口东支（V 的镜像支）', frames: VE_FRAMES },
  { role: 'P', name: '远侧盆地冷片（中途缺站）', frames: P_FRAMES },
  { role: 'N', name: '东北高原真实新生冷区', frames: N_FRAMES },
];

function distToPolyline(c: number, r: number, points: Cell[]): number {
  let best = Infinity;
  for (let i = 0; i < points.length - 1; i++) {
    const [ax, ay] = points[i];
    const [bx, by] = points[i + 1];
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1;
    let t = ((c - ax) * dx + (r - ay) * dy) / len2;
    t = Math.max(0, Math.min(1, t));
    const px = ax + t * dx;
    const py = ay + t * dy;
    best = Math.min(best, Math.hypot(c - px, r - py));
  }
  return best;
}

function gaussianLine(c: number, r: number, points: Cell[], sigma: number, amp: number): number {
  const d = distToPolyline(c, r, points);
  return amp * Math.exp(-(d * d) / (2 * sigma * sigma));
}

function bump(c: number, r: number, cc: number, rr: number, sigma: number, amp: number): number {
  return amp * Math.exp(-((c - cc) ** 2 + (r - rr) ** 2) / (2 * sigma * sigma));
}

/** 设计地形（米）：对称的分叉谷口 + 远侧盆地 + 东北高原。 */
export function terrainAt(c: number, r: number): number {
  let e = 300;
  // 南侧主谷 -> 谷口（关于 c=14 对称的入口）。
  e -= gaussianLine(c, r, [[13, 0], [13.5, 8], [14, 14]], 2.4, 190);
  // 西/东两条谷臂（镜像）。
  e -= gaussianLine(c, r, [[14, 14], [11, 17], [8, 20], [5, 22]], 2.5, 175);
  e -= gaussianLine(c, r, [[14, 14], [17, 17], [20, 20], [23, 22]], 2.5, 175);
  // 分叉鞍部与脊。
  e += bump(c, r, 14, 18, 2.6, 130);
  e += bump(c, r, 9, 24, 3.2, 90);
  e += bump(c, r, 19, 24, 3.2, 90);
  // 远侧 P 盆地（东南）。
  e -= bump(c, r, 37, 9, 3.6, 190);
  e += bump(c, r, 37, 15, 3.0, 120);
  e += bump(c, r, 43, 6, 2.6, 110);
  // 东北 N 高原。
  e += bump(c, r, 30, 24, 4.2, 130);
  e += bump(c, r, 30, 29, 5, 120);
  // 北缘抬升（关于 c=14 成对，保持谷内镜像）。
  e += bump(c, r, 22, 30, 8, 90);
  e += bump(c, r, 6, 30, 8, 90);
  return Math.max(40, Math.min(900, Math.round(e)));
}

function terrainGrid(): (number | null)[] {
  const out: (number | null)[] = [];
  for (let r = 0; r < GRID.rows; r++) for (let c = 0; c < GRID.columns; c++) out.push(terrainAt(c, r));
  return out;
}

interface StationSeed {
  id: string;
  c: number;
  r: number;
  zone: string;
  noise: number;
  extra?: boolean;
}

const STATION_SEEDS: StationSeed[] = [
  // 谷口主区：所有谷内站点关于轴 c=14（x=35km）镜像布置，保证分裂两支证据同分。
  { id: 'SAW', c: 12, r: 6, zone: 'south-approach', noise: 0.08 },
  { id: 'SAE', c: 16, r: 6, zone: 'south-approach', noise: 0.08 },
  { id: 'VMW', c: 11, r: 11, zone: 'valley-mouth', noise: 0.05 },
  { id: 'VME', c: 17, r: 11, zone: 'valley-mouth', noise: 0.05 },
  { id: 'VNW', c: 12, r: 13, zone: 'valley-mouth', noise: 0.06 },
  { id: 'VNE', c: 16, r: 13, zone: 'valley-mouth', noise: 0.06 },
  { id: 'VC', c: 14, r: 11, zone: 'valley-mouth', noise: 0.05 },
  { id: 'FORK', c: 14, r: 17, zone: 'fork-saddle', noise: 0.07 },
  // 汇合桥站：T0..T4 位于暖鞍（读数偏暖，防止两支提前合并），T5 随冷桥恢复而骤冷。
  { id: 'MB', c: 14, r: 21, zone: 'merge-bridge', noise: 0.05 },
  // 西臂。
  { id: 'W1', c: 9, r: 17, zone: 'arm-west', noise: 0.05 },
  { id: 'W2', c: 7, r: 19, zone: 'arm-west', noise: 0.06 },
  { id: 'W3', c: 10, r: 21, zone: 'arm-west', noise: 0.09 },
  { id: 'W4', c: 5, r: 20, zone: 'arm-west', noise: 0.07 },
  { id: 'W5', c: 8, r: 23, zone: 'arm-west', noise: 0.08 },
  // 东臂（W 的镜像）。
  { id: 'E1', c: 19, r: 17, zone: 'arm-east', noise: 0.05 },
  { id: 'E2', c: 21, r: 19, zone: 'arm-east', noise: 0.06 },
  { id: 'E3', c: 18, r: 21, zone: 'arm-east', noise: 0.09 },
  { id: 'E4', c: 23, r: 20, zone: 'arm-east', noise: 0.07 },
  { id: 'E5', c: 20, r: 23, zone: 'arm-east', noise: 0.08 },
  // 远侧 P 盆地：仅三站在 horizon 内；P1 在 T3 失联。
  { id: 'P1', c: 37, r: 9, zone: 'far-basin', noise: 0.06 },
  { id: 'P2', c: 35, r: 8, zone: 'far-basin', noise: 0.07 },
  { id: 'P3', c: 39, r: 10, zone: 'far-basin', noise: 0.07 },
  // 东北 N 新生区三站（此前偏暖，T5 骤冷）。
  { id: 'N1', c: 30, r: 24, zone: 'birth-plateau', noise: 0.06 },
  { id: 'N2', c: 27, r: 23, zone: 'birth-plateau', noise: 0.08 },
  { id: 'N3', c: 33, r: 25, zone: 'birth-plateau', noise: 0.08 },
  // v3 第二轮补入的加密站（仅 v3 资料包含）。
  { id: 'PX', c: 37, r: 11, zone: 'far-basin', noise: 0.05, extra: true },
];

function buildStations(round: Round): Station[] {
  return STATION_SEEDS.filter(seed => round === 'v3' || !seed.extra).map(seed => {
    const c = seed.c;
    const r = seed.r;
    return {
      id: seed.id,
      x: c * GRID.dx,
      y: r * GRID.dy,
      elevation: terrainAt(c, r),
      zone: seed.zone,
      noise: seed.noise,
    };
  });
}

/** 冷异常场：每个设计格集合以窄核向周围衰减，取最大核（保证设计格点强冷、间隔格快速回暖）。 */
function anomalyAt(timeIndex: number, c: number, r: number): number {
  let bestKernel = 0;
  let amp = 10;
  for (const truth of SCENARIO_TRUTH) {
    for (const frame of truth.frames) {
      if (frame.timeIndex !== timeIndex || frame.cells.length === 0) continue;
      if (frame.amp) amp = frame.amp;
      let nearest = Infinity;
      for (const [cc, rr] of frame.cells) {
        const d = Math.hypot(c - cc, r - rr);
        if (d < nearest) nearest = d;
      }
      const kernel = Math.exp(-(nearest * nearest) / (2 * CELL_KERNEL_SIGMA * CELL_KERNEL_SIGMA));
      if (kernel > bestKernel) bestKernel = kernel;
    }
  }
  return -amp * bestKernel;
}

function fieldTemperature(timeIndex: number, xKm: number, yKm: number, elevation: number): number {
  const c = xKm / GRID.dx;
  const r = yKm / GRID.dy;
  return BASE_TEMP[timeIndex]
    + anomalyAt(timeIndex, c, r)
    + LAPSE * (elevation - REF_ELEV) / 1000;
}

export type Round = 'v1' | 'v2' | 'v3';

export const ROUND_DESCRIPTIONS: Record<Round, { name: string; title: string; note: string }> = {
  v1: {
    name: 'round1-initial',
    title: '第一轮：值班台初版资料（P1 于 T3 失联）',
    note: 'T3 远侧盆地无 P1 读数；追查只能给出跨缺测“无法确认”桥接，不能判定 P 冷区消失。',
  },
  v2: {
    name: 'round2-recovered',
    title: '第二轮：补入 P1 的 T3 站 logger 实测',
    note: 'P3 在 T3 重现，P 链由两段相邻继续证据取代缺口桥接，关联重新判定。',
  },
  v3: {
    name: 'round3-supplement',
    title: '第三轮：再补入加密站 PX 全序列实测',
    note: 'P 链格点/站点证据升级为 strong；旧两轮运行目录原样保留、仍可核对。',
  },
};

export interface ScenarioBundle {
  times: string[];
  profile: Model;
  options: LineageOptions;
  rounds: Record<Round, Dataset>;
  truth: RoleTruth[];
}

export function buildScenario(): ScenarioBundle {
  const profile: Model = {
    id: 'valley-lineage-profile',
    rangeKm: 5.5,
    crossRangeKm: 5.5,
    azimuthDegrees: 0,
    sill: 6,
    nugget: 0.02,
    lapsePerKm: LAPSE,
    horizonKm: 11,
    neighbors: 6,
    minNeighbors: 3,
    maxStdDev: 2.5,
  };
  const options: LineageOptions = {
    coldThresholdC: 5,
    z: 1,
    minimumCells: 3,
    diagonal: false,
    maxMoveKm: 24,
    linkScoreFloor: 0.25,
    maxDegree: 3,
    gapRadiusKm: 15,
    maxGapFrames: 2,
    tieEps: 1e-9,
    weights: { overlap: 0.34, edge: 0.2, position: 0.16, station: 0.16, certainty: 0.14 },
  };

  const rounds = {} as Record<Round, Dataset>;
  for (const round of ['v1', 'v2', 'v3'] as Round[]) {
    const stations = buildStations(round);
    const observations = SCENARIO_TIMES.flatMap((time, t) =>
      stations.map(station => {
        const outage = round === 'v1' && station.id === 'P1' && t === 3;
        if (outage) {
          return { station: station.id, time, temperature: null, quality: 'missing' as const };
        }
        const temperature = Math.round(fieldTemperature(t, station.x, station.y, station.elevation) * 100) / 100;
        const estimated = station.id === 'W3' && t === 2;
        return {
          station: station.id,
          time,
          temperature,
          quality: (estimated ? 'estimated' : 'normal') as 'normal' | 'estimated',
        };
      }));
    rounds[round] = {
      id: `valley-lineage-${round}`,
      stations,
      observations,
      grid: { ...GRID, terrain: terrainGrid() },
    };
  }

  return { times: SCENARIO_TIMES, profile, options, rounds, truth: SCENARIO_TRUTH };
}

/** 供验收把报告区域映射到剧情角色：按与真值格集合的重叠数贪心匹配。 */
export function mapRegionsToTruth(report: {
  times: string[];
  frames: { timeIndex: number; regions: { id: string; indices: number[] }[] }[];
}, truth: RoleTruth[]): Map<string, { role: string; timeIndex: number; overlap: number }> {
  const result = new Map<string, { role: string; timeIndex: number; overlap: number }>();
  const pairs: { regionId: string; role: string; timeIndex: number; overlap: number }[] = [];
  for (const frame of report.frames) {
    for (const region of frame.regions) {
      const regionSet = new Set(region.indices);
      for (const role of truth) {
        for (const rf of role.frames) {
          if (rf.timeIndex !== frame.timeIndex) continue;
          const overlap = rf.cells.filter(([c, r]) => regionSet.has(r * GRID.columns + c)).length;
          if (overlap > 0) pairs.push({ regionId: region.id, role: role.role, timeIndex: frame.timeIndex, overlap });
        }
      }
    }
  }
  pairs.sort((a, b) => b.overlap - a.overlap);
  const used = new Set<string>();
  for (const pair of pairs) {
    const key = `${pair.timeIndex}:${pair.regionId}`;
    if (used.has(key)) continue;
    used.add(key);
    result.set(pair.regionId, { role: pair.role, timeIndex: pair.timeIndex, overlap: pair.overlap });
  }
  return result;
}
