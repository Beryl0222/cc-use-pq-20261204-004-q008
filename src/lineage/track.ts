
import { readFileSync } from 'node:fs';
import { hash, Observations } from '../data/samples.js';
import { readDataset, readModel, type Dataset, type Model } from '../data/contract.js';
import { surface, type Surface } from '../operator/surface.js';
import { extractRegions, missingStationsNearRegion } from './regions.js';
import { buildBoundaryReport, computeLink, mapCellStations, type CellStationIndex } from './evidence.js';
import { buildGraph, classifyEvents, lineageComponents, selectCanonicalLinks } from './graph.js';
import { buildLedger } from './ledger.js';
import {
  DEFAULT_LINEAGE_OPTIONS,
  LINEAGE_VERSION,
  resolveOptions,
  type BoundaryReport,
  type LineageOptions,
  type LineageReport,
  type LinkRecord,
} from './types.js';

export interface TrackInput {
  /** 已解析的资料；与 dataPath 二选一。 */
  dataset?: Dataset;
  dataPath?: string;
  profile: Model;
  options?: Partial<LineageOptions>;
  /** 只追查这些时刻（必须是资料中已登记且升序的时刻）；默认全部。 */
  times?: string[];
  /** 注入时间戳（测试用）。 */
  now?: string;
}

export interface TrackResult {
  report: LineageReport;
  observations: Observations;
  surfaces: Surface[];
}

function stationPositions(dataset: Dataset): Map<string, { x: number; y: number }> {
  return new Map(dataset.stations.map(s => [s.id, { x: s.x, y: s.y }]));
}

/**
 * 对一份站点资料运行完整的区域来路追查。
 * 纯函数式核心：同样的资料、模型与选项产生同样的报告（createdAt 除外）。
 */
export function trackLineage(input: TrackInput): TrackResult {
  const options = resolveOptions({ ...DEFAULT_LINEAGE_OPTIONS, ...(input.options ?? {}) });
  const dataset = input.dataset ?? readDataset(JSON.parse(readFileSync(input.dataPath!, 'utf8')));
  const observations = new Observations(dataset);
  const times = input.times ?? observations.times;
  if (times.length < 1) throw new Error('lineage · 至少需要一个时刻');
  for (let i = 0; i < times.length; i++) {
    if (!observations.times.includes(times[i])) throw new Error('lineage · 资料未登记时刻 ' + times[i]);
    if (i > 0 && !(times[i] > times[i - 1])) throw new Error('lineage · 时刻必须严格升序: ' + times.join(','));
  }

  const positions = stationPositions(dataset);
  const surfaces: Surface[] = [];
  const frames = times.map((time, timeIndex) => {
    const report = surface(observations, input.profile, time, { tile: 24, cache: 128 });
    surfaces.push(report);
    const frame = extractRegions(report, timeIndex, options);
    for (const region of frame.regions) {
      region.missingWithin = missingStationsNearRegion(
        region, frame.missingStations, positions, dataset.grid, options.gapRadiusKm,
      );
    }
    return frame;
  });

  const cellStations: CellStationIndex[] = surfaces.map(mapCellStations);
  const boundaries: BoundaryReport[] = [];

  // 相邻时刻边界。
  for (let step = 0; step < frames.length - 1; step++) {
    const fromFrame = frames[step];
    const toFrame = frames[step + 1];
    const links: LinkRecord[] = [];
    for (const a of fromFrame.regions) {
      for (const b of toFrame.regions) {
        const endpointMissing = [
          ...missingStationsNearRegion(a, fromFrame.missingStations, positions, dataset.grid, options.gapRadiusKm),
          ...missingStationsNearRegion(b, toFrame.missingStations, positions, dataset.grid, options.gapRadiusKm),
        ].sort();
        links.push(computeLink(a, b, {
          grid: dataset.grid,
          options,
          step,
          fromTime: fromFrame.time,
          toTime: toFrame.time,
          fromCellStations: cellStations[step],
          toCellStations: cellStations[step + 1],
          endpointMissing,
        }));
      }
    }
    const selected = selectCanonicalLinks(links, options);
    const events = classifyEvents(step, fromFrame.time, toFrame.time, true, links, selected);
    boundaries.push(buildBoundaryReport({
      step,
      fromTime: fromFrame.time,
      toTime: toFrame.time,
      adjacent: true,
      links,
      fromIds: fromFrame.regions.map(r => r.id),
      toIds: toFrame.regions.map(r => r.id),
      options,
      events,
    }));
  }

  // 跨缺测帧的证据缺口桥接：消失的不是区域，而是中间帧的观测覆盖。
  const gapBoundaries: BoundaryReport[] = [];
  const bridgedFrom = new Set<string>();
  const bridgedTo = new Set<string>();
  for (let k = 0; k < frames.length - 1; k++) {
    const adjacent = boundaries[k];
    const hasOut = new Set(adjacent.links.filter(l => l.selected).map(l => l.from));
    const uncoveredLeft = frames[k].regions.filter(r => !hasOut.has(r.id) && !bridgedFrom.has(r.id));
    for (const left of uncoveredLeft) {
      const candidates: { right: typeof frames[number]['regions'][number]; link: LinkRecord; justified: boolean }[] = [];
      for (let j = k + 2; j <= Math.min(frames.length - 1, k + 1 + options.maxGapFrames); j++) {
        const rightAdjacent = boundaries[j - 1];
        const hasIn = new Set(rightAdjacent.links.filter(l => l.selected).map(l => l.to));
        for (const right of frames[j].regions) {
          if (hasIn.has(right.id) || bridgedTo.has(right.id)) continue;
          const link = computeLink(left, right, {
            grid: dataset.grid,
            options,
            step: k,
            fromTime: frames[k].time,
            toTime: frames[j].time,
            acrossGap: true,
            gapTimeIndices: Array.from({ length: j - k - 1 }, (_, d) => k + 1 + d),
            fromCellStations: cellStations[k],
            toCellStations: cellStations[j],
          });
          // 核查中间缺测帧：足迹内有多少格点失去支持、哪些站点缺测。
          const footprint = new Set<number>([...left.indices, ...right.indices]);
          const gapStates: Record<string, number> = {};
          const relevantMissing = new Set<string>();
          for (let g = k + 1; g < j; g++) {
            const gapSurface = surfaces[g];
            for (const cell of footprint) {
              const state = gapSurface.state[cell] ?? 'outside';
              gapStates[state] = (gapStates[state] ?? 0) + 1;
            }
            for (const id of gapSurface.missing) {
              const pos = positions.get(id);
              const nearCells = left.indices.some(i => {
                const x = dataset.grid.x + (i % dataset.grid.columns) * dataset.grid.dx;
                const y = dataset.grid.y + Math.floor(i / dataset.grid.columns) * dataset.grid.dy;
                return pos ? Math.hypot(pos.x - x, pos.y - y) <= options.gapRadiusKm : false;
              }) || right.indices.some(i => {
                const x = dataset.grid.x + (i % dataset.grid.columns) * dataset.grid.dx;
                const y = dataset.grid.y + Math.floor(i / dataset.grid.columns) * dataset.grid.dy;
                return pos ? Math.hypot(pos.x - x, pos.y - y) <= options.gapRadiusKm : false;
              }) || left.stations.includes(id) || right.stations.includes(id);
              if (nearCells) relevantMissing.add(id);
            }
          }
          link.gapCellStates = gapStates;
          link.missingStations = [...relevantMissing].sort();
          if (link.missingStations.length) link.gaps.push('缺测帧相关站点：' + link.missingStations.join('、'));
          const unsupportedFootprint = (gapStates.unsupported ?? 0) + (gapStates.unstable ?? 0);
          const justified = link.feasible
            && (link.overlapCells > 0 || link.boundaryContacts > 0 || link.cellSupportedStations.length >= 2)
            && (link.missingStations.length > 0 || unsupportedFootprint > 0);
          candidates.push({ right, link, justified });
        }
      }
      const best = candidates.filter(c => c.justified).sort((a, b) => b.link.score - a.link.score || a.link.id.localeCompare(b.link.id))[0];
      if (best) {
        best.link.selected = true;
        const selectedIds = new Set([best.link.id]);
        const events = classifyEvents(k, frames[k].time, frames[best.right.timeIndex].time, false, [best.link], selectedIds);
        gapBoundaries.push(buildBoundaryReport({
          step: k,
          fromTime: frames[k].time,
          toTime: frames[best.right.timeIndex].time,
          adjacent: false,
          links: [best.link],
          fromIds: [left.id],
          toIds: [best.right.id],
          options,
          events,
        }));
        bridgedFrom.add(left.id);
        bridgedTo.add(best.right.id);
      }
    }
  }
  gapBoundaries.sort((a, b) => a.step - b.step || a.toTime.localeCompare(b.toTime));

  const reportLike = { frames, boundaries, gapBoundaries };
  const graph = buildGraph(reportLike);
  const ledger = buildLedger(frames, graph.edges, [...boundaries, ...gapBoundaries]);
  const draftReport: LineageReport = {
    version: 1,
    kind: 'region-lineage',
    toolVersion: LINEAGE_VERSION,
    datasetId: dataset.id,
    dataHash: observations.signature,
    profileId: input.profile.id,
    modelHash: hash(input.profile),
    grid: {
      x: dataset.grid.x, y: dataset.grid.y, columns: dataset.grid.columns, rows: dataset.grid.rows,
      dx: dataset.grid.dx, dy: dataset.grid.dy, terrain: dataset.grid.terrain,
    },
    options,
    times: frames.map(f => f.time),
    frames,
    boundaries,
    gapBoundaries,
    graph,
    components: [],
    events: [],
    ledger,
    summary: {
      regions: frames.reduce((n, f) => n + f.regions.length, 0),
      links: boundaries.reduce((n, b) => n + b.links.length, 0) + gapBoundaries.reduce((n, b) => n + b.links.length, 0),
      selectedLinks: graph.edges.length,
      relations: { continue: 0, split: 0, merge: 0, unconfirmed: 0, birth: 0, death: 0 },
      ambiguousBoundaries: 0,
      gapBridges: gapBoundaries.length,
    },
    createdAt: input.now ?? new Date().toISOString(),
  };
  const components = lineageComponents(draftReport);

  const allEvents = [...boundaries.flatMap(b => b.events), ...gapBoundaries.flatMap(b => b.events)];
  const relations = { ...draftReport.summary.relations };
  for (const event of allEvents) relations[event.kind]++;
  const incomingIds = new Set(graph.edges.map(e => e.to));
  const outgoingIds = new Set(graph.edges.map(e => e.from));
  for (const frame of frames) {
    for (const region of frame.regions) {
      if (region.timeIndex > 0 && !incomingIds.has(region.id)) relations.birth++;
      if (region.timeIndex < frames.length - 1 && !outgoingIds.has(region.id)) relations.death++;
    }
  }

  const report: LineageReport = {
    ...draftReport,
    components,
    events: allEvents.sort((a, b) => a.segment - b.segment || a.kind.localeCompare(b.kind)),
    summary: {
      ...draftReport.summary,
      relations,
      ambiguousBoundaries: [...boundaries, ...gapBoundaries].filter(b => b.ambiguous).length,
    },
  };
  return { report, observations, surfaces };
}

/** 从 JSON 文件路径运行（CLI 用）。 */
export function trackLineageFiles(dataPath: string, profilePath: string, options?: Partial<LineageOptions>, times?: string[]): LineageReport {
  const dataset = readDataset(JSON.parse(readFileSync(dataPath, 'utf8')));
  const profile = readModel(JSON.parse(readFileSync(profilePath, 'utf8')));
  return trackLineage({ dataset, profile, options, times }).report;
}
