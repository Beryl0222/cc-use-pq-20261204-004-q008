
import type { Grid } from '../data/contract.js';
import type { Surface } from '../operator/surface.js';
import type { CellGrade, FrameRecord, LineageOptions, RegionRecord } from './types.js';

/** 格点偏移 -> 平面坐标（与 contract.cell 的展开约定一致：从左下坐标按间距展开）。 */
export function cellXY(grid: Grid, index: number): { x: number; y: number } {
  return {
    x: grid.x + (index % grid.columns) * grid.dx,
    y: grid.y + Math.floor(index / grid.columns) * grid.dy,
  };
}

function neighbors(index: number, columns: number, rows: number, diagonal: boolean, visit: (n: number) => void): void {
  const col = index % columns;
  const row = Math.floor(index / columns);
  for (let dr = -1; dr <= 1; dr++) {
    for (let dc = -1; dc <= 1; dc++) {
      if (dc === 0 && dr === 0) continue;
      if (!diagonal && dc !== 0 && dr !== 0) continue;
      const c = col + dc;
      const r = row + dr;
      if (c >= 0 && r >= 0 && c < columns && r < rows) {
        visit(r * columns + c);
      }
    }
  }
}

interface RawCell {
  index: number;
  grade: CellGrade;
}

/**
 * 从一个时刻的插值表面提取降温（冷）区。
 * 冷区掩膜 = 有可用预测且估计温度 <= 阈值的格点；
 * 其中 value + z*deviation <= 阈值 且表面状态为 estimated 的格点记为 confirmed，
 * 其余（置信区间上界仍跨过阈值，或表面 uncertain）只记 possible——
 * 后者可以支持“可能降温”，但不能单独支撑确定性关联。
 */
export function extractRegions(surface: Surface, timeIndex: number, options: LineageOptions): FrameRecord {
  const grid = surface.grid;
  const n = grid.columns * grid.rows;
  const coldGrade = new Map<number, CellGrade>();
  let unsupportedCells = 0;
  for (let i = 0; i < n; i++) {
    const state = surface.state[i];
    if (state === 'unsupported' || state === 'unstable') {
      unsupportedCells++;
      continue;
    }
    const preview = surface.values[i];
    if (!preview) continue;
    if (preview.value > options.coldThresholdC) continue;
    const upper = preview.value + options.z * preview.deviation;
    const grade: CellGrade = state === 'estimated' && upper <= options.coldThresholdC ? 'confirmed' : 'possible';
    coldGrade.set(i, grade);
  }

  const visited = new Uint8Array(n);
  const queue = new Int32Array(n);
  const components: RawCell[][] = [];
  for (let start = 0; start < n; start++) {
    if (visited[start] || !coldGrade.has(start)) continue;
    const component: RawCell[] = [];
    let size = 1;
    queue[0] = start;
    visited[start] = 1;
    for (let read = 0; read < size; read++) {
      const index = queue[read];
      component.push({ index, grade: coldGrade.get(index)! });
      neighbors(index, grid.columns, grid.rows, options.diagonal, next => {
        if (!visited[next] && coldGrade.has(next)) {
          visited[next] = 1;
          queue[size++] = next;
        }
      });
    }
    if (component.length >= options.minimumCells) {
      components.push(component);
    }
  }

  // 确定性排序：最上行（row 最小）、最左列、首个格点偏移。
  components.sort((a, b) => {
    const ra = Math.min(...a.map(c => Math.floor(c.index / grid.columns)));
    const rb = Math.min(...b.map(c => Math.floor(c.index / grid.columns)));
    if (ra !== rb) return ra - rb;
    const ca = Math.min(...a.map(c => c.index % grid.columns));
    const cb = Math.min(...b.map(c => c.index % grid.columns));
    if (ca !== cb) return ca - cb;
    return Math.min(...a.map(c => c.index)) - Math.min(...b.map(c => c.index));
  });

  const stationCoords = new Map<string, { x: number; y: number }>();
  // Surface 不携带站点坐标；由调用方通过 attachStationCoords 注入更稳妥，
  // 这里缺失时 missingWithin 留空，track 层会补算。
  void stationCoords;

  const regions: RegionRecord[] = components.map((component, ordinal) => {
    const indices = component.map(c => c.index).sort((a, b) => a - b);
    const gradeByIndex = new Map(component.map(c => [c.index, c.grade]));
    const grades = indices.map(i => gradeByIndex.get(i)!);
    let minCol = grid.columns;
    let maxCol = -1;
    let minRow = grid.rows;
    let maxRow = -1;
    let sx = 0;
    let sy = 0;
    let tempSum = 0;
    let minTemp = Infinity;
    const stationSet = new Set<string>();
    const stationCells: Record<string, number> = {};
    for (const i of indices) {
      const col = i % grid.columns;
      const row = Math.floor(i / grid.columns);
      minCol = Math.min(minCol, col);
      maxCol = Math.max(maxCol, col);
      minRow = Math.min(minRow, row);
      maxRow = Math.max(maxRow, row);
      const p = cellXY(grid, i);
      sx += p.x;
      sy += p.y;
      const preview = surface.values[i]!;
      tempSum += preview.value;
      minTemp = Math.min(minTemp, preview.value);
      for (const station of preview.stations) {
        stationSet.add(station);
        stationCells[station] = (stationCells[station] ?? 0) + 1;
      }
    }
    const confirmedCells = grades.filter(g => g === 'confirmed').length;
    const cells = indices.length;
    const support: RegionRecord['support'] =
      confirmedCells === cells ? 'confirmed' : confirmedCells * 2 >= cells ? 'partial' : 'tentative';
    return {
      id: `${timeIndex}-R${ordinal + 1}`,
      time: surface.time,
      timeIndex,
      ordinal: ordinal + 1,
      cells,
      confirmedCells,
      possibleCells: cells - confirmedCells,
      indices,
      grades,
      bbox: { minCol, maxCol, minRow, maxRow },
      centroid: { x: sx / cells, y: sy / cells },
      meanTemperature: tempSum / cells,
      minTemperature: minTemp,
      stations: [...stationSet].sort(),
      stationCells,
      missingWithin: [],
      support,
    };
  });

  return {
    time: surface.time,
    timeIndex,
    surfaceHash: surface.resultHash,
    missingStations: [...surface.missing].sort(),
    counts: { ...surface.counts, cold: coldGrade.size, unsupportedCells },
    regions,
  };
}

/** 找出在某时刻缺测、且距区域任一格点不超过 radiusKm 的站点。 */
export function missingStationsNearRegion(
  region: RegionRecord,
  missing: string[],
  stationPositions: Map<string, { x: number; y: number }>,
  grid: Grid,
  radiusKm: number,
): string[] {
  const points = region.indices.map(i => cellXY(grid, i));
  const hit: string[] = [];
  for (const id of missing) {
    const pos = stationPositions.get(id);
    if (!pos) continue;
    let nearest = Infinity;
    for (const p of points) {
      const d = Math.hypot(pos.x - p.x, pos.y - p.y);
      if (d < nearest) nearest = d;
      if (nearest <= radiusKm) break;
    }
    if (nearest <= radiusKm) hit.push(id);
  }
  return hit.sort();
}
