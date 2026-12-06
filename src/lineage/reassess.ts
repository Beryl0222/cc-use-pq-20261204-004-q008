
import type { LineageReport } from './types.js';

export interface RegionMatch {
  timeIndex: number;
  oldId: string;
  newId: string;
  overlapCells: number;
  oldCells: number;
  newCells: number;
}

export interface LinkChange {
  key: string;
  step: number;
  oldRelation: string;
  newRelation: string;
  oldGrade?: string;
  newGrade?: string;
  oldScore?: number;
  newScore?: number;
  addedStations: string[];
  removedStations: string[];
  overlapDelta: number;
  changed: boolean;
}

export interface GapResolution {
  oldGapLinkId: string;
  oldFrom: string;
  oldTo: string;
  oldMissingStations: string[];
  newPath: { step: number; from: string; to: string; relation: string; grade: string; overlapCells: number; stations: string[] }[];
  resolved: boolean;
  note: string;
}

export interface Reassessment {
  oldName: string;
  newName: string;
  oldDataSha: string;
  newDataSha: string;
  dataChanged: boolean;
  regionMatches: RegionMatch[];
  newRegions: { time: string; id: string; cells: number }[];
  disappearedRegions: { time: string; id: string; cells: number }[];
  linkChanges: LinkChange[];
  gapResolutions: GapResolution[];
  notes: string[];
}

/** 同一栅格/时刻下按格点重叠匹配两轮运行的区域（补数据不应改变地理坐标）。 */
export function matchRegionsAcrossRuns(oldReport: LineageReport, newReport: LineageReport): RegionMatch[] {
  const matches: RegionMatch[] = [];
  for (const oldFrame of oldReport.frames) {
    const newFrame = newReport.frames.find(f => f.time === oldFrame.time);
    if (!newFrame) continue;
    const pairs: { oldId: string; newId: string; overlap: number; oldCells: number; newCells: number }[] = [];
    for (const oldRegion of oldFrame.regions) {
      const oldSet = new Set(oldRegion.indices);
      for (const newRegion of newFrame.regions) {
        const overlap = newRegion.indices.filter(i => oldSet.has(i)).length;
        if (overlap > 0) {
          pairs.push({ oldId: oldRegion.id, newId: newRegion.id, overlap, oldCells: oldRegion.cells, newCells: newRegion.cells });
        }
      }
    }
    pairs.sort((a, b) => b.overlap - a.overlap);
    const usedOld = new Set<string>();
    const usedNew = new Set<string>();
    for (const pair of pairs) {
      if (usedOld.has(pair.oldId) || usedNew.has(pair.newId)) continue;
      usedOld.add(pair.oldId);
      usedNew.add(pair.newId);
      matches.push({
        timeIndex: oldFrame.timeIndex,
        oldId: pair.oldId,
        newId: pair.newId,
        overlapCells: pair.overlap,
        oldCells: pair.oldCells,
        newCells: pair.newCells,
      });
    }
  }
  return matches.sort((a, b) => a.timeIndex - b.timeIndex || a.oldId.localeCompare(b.oldId));
}

export function reassessRuns(oldReport: LineageReport, newReport: LineageReport, oldName: string, newName: string): Reassessment {
  const matches = matchRegionsAcrossRuns(oldReport, newReport);
  const oldToNew = new Map(matches.map(m => [m.oldId, m.newId]));
  const notes: string[] = [];
  if (oldReport.dataHash !== newReport.dataHash) {
    notes.push(`资料摘要变化：${oldReport.dataHash.slice(0, 12)} → ${newReport.dataHash.slice(0, 12)}（补入实测后重新判定）`);
  }

  const oldLinkByKey = new Map<string, (typeof oldReport.graph.edges)[number]>();
  for (const edge of oldReport.graph.edges) {
    const from = oldToNew.get(edge.from) ?? edge.from;
    const to = oldToNew.get(edge.to) ?? edge.to;
    oldLinkByKey.set(`${edge.step}:${from}->${to}`, edge);
  }
  const newLinkByKey = new Map<string, (typeof newReport.graph.edges)[number]>();
  for (const edge of newReport.graph.edges) newLinkByKey.set(`${edge.step}:${edge.from}->${edge.to}`, edge);

  const oldLinkRecordById = new Map([...oldReport.boundaries, ...oldReport.gapBoundaries].flatMap(b => b.links).map(l => [l.id, l]));
  const newLinkRecordByPair = new Map([...newReport.boundaries, ...newReport.gapBoundaries].flatMap(b => b.links).map(l => [`${l.step}:${l.from}->${l.to}`, l]));

  const linkChanges: LinkChange[] = [];
  for (const [key, oldEdge] of oldLinkByKey) {
    const newEdge = newLinkByKey.get(key);
    const oldLink = oldLinkRecordById.get(oldEdge.linkId);
    if (!newEdge) {
      linkChanges.push({
        key, step: oldEdge.step, oldRelation: oldEdge.relation, newRelation: 'absent',
        oldGrade: oldEdge.grade, oldScore: oldEdge.score, changed: true,
        addedStations: [], removedStations: oldLink?.cellSupportedStations ?? [], overlapDelta: -oldEdge.overlapCells,
      });
      continue;
    }
    const newLink = newLinkRecordByPair.get(key);
    const added = (newLink?.cellSupportedStations ?? []).filter(id => !(oldLink?.cellSupportedStations ?? []).includes(id));
    const removed = (oldLink?.cellSupportedStations ?? []).filter(id => !(newLink?.cellSupportedStations ?? []).includes(id));
    const changed = oldEdge.relation !== newEdge.relation || oldEdge.grade !== newEdge.grade
      || Math.abs(oldEdge.score - newEdge.score) > 1e-9 || added.length > 0;
    if (changed) {
      linkChanges.push({
        key, step: oldEdge.step, oldRelation: oldEdge.relation, newRelation: newEdge.relation,
        oldGrade: oldEdge.grade, newGrade: newEdge.grade,
        oldScore: oldEdge.score, newScore: newEdge.score,
        addedStations: added, removedStations: removed,
        overlapDelta: newEdge.overlapCells - oldEdge.overlapCells, changed,
      });
    }
  }

  // 缺口桥接是否被补测后的相邻链取代。
  const gapResolutions: GapResolution[] = [];
  for (const gapBoundary of oldReport.gapBoundaries) {
    for (const gapLink of gapBoundary.links) {
      const oldFromNew = oldToNew.get(gapLink.from) ?? gapLink.from;
      const oldToNew2 = oldToNew.get(gapLink.to) ?? gapLink.to;
      // 在新图中寻找 oldFromNew -> oldToNew2 的时间正序路径。
      const path: GapResolution['newPath'] = [];
      let cursor = oldFromNew;
      const visited = new Set<string>();
      let resolved = false;
      while (!visited.has(cursor)) {
        visited.add(cursor);
        const edge = newReport.graph.edges
          .filter(e => e.from === cursor && e.to !== cursor)
          .sort((a, b) => a.step - b.step)[0];
        if (!edge) break;
        const rec = newLinkRecordByPair.get(`${edge.step}:${edge.from}->${edge.to}`);
        path.push({
          step: edge.step, from: edge.from, to: edge.to, relation: edge.relation, grade: edge.grade,
          overlapCells: edge.overlapCells, stations: rec?.cellSupportedStations ?? [],
        });
        cursor = edge.to;
        if (cursor === oldToNew2) {
          resolved = true;
          break;
        }
      }
      gapResolutions.push({
        oldGapLinkId: gapLink.id,
        oldFrom: gapLink.from,
        oldTo: gapLink.to,
        oldMissingStations: gapLink.missingStations,
        newPath: path,
        resolved,
        note: resolved
          ? `补入缺测帧实测后，旧版“无法确认”桥接被 ${path.length} 段相邻证据链取代（${path.map(h => `${h.from}→${h.to}/${h.relation}`).join('，')}）`
          : '新版仍未形成连续证据链，关联继续保留为无法确认',
      });
      if (resolved) notes.push(gapResolutions[gapResolutions.length - 1].note);
    }
  }

  const matchedOld = new Set(matches.map(m => m.oldId));
  const matchedNew = new Set(matches.map(m => m.newId));
  const newRegions = newReport.frames.flatMap(f => f.regions)
    .filter(r => !matchedNew.has(r.id))
    .map(r => ({ time: r.time, id: r.id, cells: r.cells }));
  const disappearedRegions = oldReport.frames.flatMap(f => f.regions)
    .filter(r => !matchedOld.has(r.id))
    .map(r => ({ time: r.time, id: r.id, cells: r.cells }));

  return {
    oldName, newName,
    oldDataSha: oldReport.dataHash, newDataSha: newReport.dataHash,
    dataChanged: oldReport.dataHash !== newReport.dataHash,
    regionMatches: matches,
    newRegions, disappearedRegions,
    linkChanges: linkChanges.filter(c => c.changed),
    gapResolutions,
    notes,
  };
}
