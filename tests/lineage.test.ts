
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  DEFAULT_LINEAGE_OPTIONS,
  resolveOptions,
  type LinkRecord,
  type LineageOptions,
  type RegionRecord,
} from '../src/lineage/types.js';
import { computeLink, enumerateOptimalMatchings, isMatchable } from '../src/lineage/evidence.js';
import { classifyEvents, selectCanonicalLinks } from '../src/lineage/graph.js';
import { LineageStore } from '../src/lineage/store.js';
import { buildScenario } from '../src/lineage/scenario.js';
import { trackLineage } from '../src/lineage/track.js';

const GRID = { x: 0, y: 0, columns: 20, rows: 20, dx: 1, dy: 1, terrain: new Array<number | null>(400).fill(120) };
const OPTS: LineageOptions = resolveOptions({ ...DEFAULT_LINEAGE_OPTIONS, maxMoveKm: 30, linkScoreFloor: 0.2 });

function makeRegion(id: string, timeIndex: number, cells: [number, number][], grade: 'confirmed' | 'possible' = 'confirmed'): RegionRecord {
  const indices = cells.map(([c, r]) => r * GRID.columns + c).sort((a, b) => a - b);
  let sx = 0;
  let sy = 0;
  for (const [c, r] of cells) { sx += c * GRID.dx + GRID.x; sy += r * GRID.dy + GRID.y; }
  return {
    id, time: `T${timeIndex}`, timeIndex, ordinal: 1,
    cells: indices.length, confirmedCells: grade === 'confirmed' ? indices.length : 0,
    possibleCells: grade === 'possible' ? indices.length : 0,
    indices, grades: indices.map(() => grade),
    bbox: { minCol: 0, maxCol: 0, minRow: 0, maxRow: 0 },
    centroid: { x: sx / cells.length, y: sy / cells.length },
    meanTemperature: 3, minTemperature: 2,
    stations: ['S1'], stationCells: { S1: indices.length },
    missingWithin: [], support: grade === 'confirmed' ? 'confirmed' : 'partial',
  };
}

function linkBetween(a: RegionRecord, b: RegionRecord, step = 0, extra: Partial<Parameters<typeof computeLink>[2]> = {}, options: LineageOptions = OPTS): LinkRecord {
  return computeLink(a, b, {
    grid: GRID, options, step, fromTime: a.time, toTime: b.time, ...extra,
  });
}

function syntheticLink(id: string, from: string, to: string, score: number): LinkRecord {
  return {
    id, step: 0, fromTime: 't0', toTime: 't1', from, to, acrossGap: false, gapTimeIndices: [],
    feasible: true, selected: false, grade: 'supported', score,
    parts: { overlap: 1, edge: 0, position: 1, station: 1, certainty: 1 },
    overlapCells: 2, overlapIndices: [0, 1], overlapFromRatio: 1, overlapToRatio: 1,
    boundaryContacts: 0, minCellDistanceKm: 0, centroidDistanceKm: 1, moveBudgetKm: 30,
    cellSupportedStations: ['S1'], sharedStations: ['S1'], stationOverlapCells: { S1: 2 },
    confirmedOverlapCells: 2, possibleOverlapCells: 0, missingStations: [],
    reasons: [], gaps: [],
  };
}

test('移动范围是闸门；仅有距离接近而无格点/边缘/站点传递的两个冷区不会被合并', () => {
  const gate = resolveOptions({ ...DEFAULT_LINEAGE_OPTIONS, maxMoveKm: 5, linkScoreFloor: 0.2 });
  // A 与 B 之间隔一列（无共边、无重叠、无共同格点站点），质心距离在闸门内。
  const a = makeRegion('A', 0, [[4, 4], [5, 4]]);
  const b = makeRegion('B', 1, [[7, 4], [8, 4]]);
  const link = linkBetween(a, b, 0, {}, gate);
  assert.equal(link.feasible, true, '质心距离 3km 在 5km 闸门内');
  assert.equal(link.overlapCells, 0);
  assert.equal(link.boundaryContacts, 0);
  assert.equal(isMatchable(link, gate.linkScoreFloor), false, '纯位置接近不得进入匹配/选边');
  const chosen = selectCanonicalLinks([link], gate);
  assert.equal(chosen.size, 0, '规范图不得选中 proximity-only 关联');
  assert.ok(link.reasons.some(r => r.includes('仅位置接近')));

  // 超出值班员移动范围时直接不可行。
  const far = makeRegion('F', 1, [[18, 18], [19, 18]]);
  const farLink = linkBetween(a, far, 0, {}, gate);
  assert.equal(farLink.feasible, false, '质心距离约 19.8km 超出 5km 闸门');
  assert.equal(isMatchable(farLink, gate.linkScoreFloor), false);
});

test('最优一一匹配枚举保留全部同分最优解，不把任意同分解当作唯一答案', () => {
  // 加权同分：A-C 0.9 + B-D 0.7 = 1.6；A-D 0.8 + B-C 0.8 = 1.6。
  const weightedTie = enumerateOptimalMatchings(
    [syntheticLink('l1', 'A', 'C', 0.9), syntheticLink('l2', 'A', 'D', 0.8),
      syntheticLink('l3', 'B', 'C', 0.8), syntheticLink('l4', 'B', 'D', 0.7)],
    ['A', 'B'], ['C', 'D'], OPTS);
  assert.equal(weightedTie.ambiguous, true);
  assert.equal(weightedTie.count, 2);
  assert.equal(weightedTie.bestScore, 1.6);
  const tieKeys = weightedTie.matchings.map(m => m.assignment.map(a => `${a.from}->${a.to}`).sort().join(',')).sort();
  assert.deepEqual(tieKeys, ['A->C,B->D', 'A->D,B->C']);

  const allEqual = enumerateOptimalMatchings(
    [syntheticLink('x1', 'A', 'C', 0.7), syntheticLink('x2', 'A', 'D', 0.7),
      syntheticLink('x3', 'B', 'C', 0.7), syntheticLink('x4', 'B', 'D', 0.7)],
    ['A', 'B'], ['C', 'D'], OPTS);
  assert.equal(allEqual.ambiguous, true);
  assert.equal(allEqual.count, 2, '2x2 全同分时恰有两个完美匹配');

  const unique = enumerateOptimalMatchings(
    [syntheticLink('u1', 'A', 'C', 0.9), syntheticLink('u2', 'A', 'D', 0.1),
      syntheticLink('u3', 'B', 'C', 0.1), syntheticLink('u4', 'B', 'D', 0.8)],
    ['A', 'B'], ['C', 'D'], OPTS);
  assert.equal(unique.ambiguous, false);
  assert.equal(unique.count, 1);
  assert.deepEqual(unique.matchings[0].assignment.map(a => `${a.from}->${a.to}`).sort(), ['A->C', 'B->D']);
});

test('关系分类识别分裂、合并与跨缺测无法确认', () => {
  // 一个父区与两个子区各有格点重叠 -> split。
  const parent = makeRegion('P', 0, Array.from({ length: 15 }, (_, i) => [8 + (i % 5), 8 + Math.floor(i / 5)] as [number, number]));
  const childW = makeRegion('CW', 1, [[4, 10], [5, 10], [6, 10], [7, 10], [8, 10], [4, 11], [5, 11], [6, 11], [7, 11], [8, 11], [4, 12], [5, 12], [6, 12], [7, 12], [8, 12]]);
  const childE = makeRegion('CE', 1, [[12, 10], [13, 10], [14, 10], [15, 10], [16, 10], [12, 11], [13, 11], [14, 11], [15, 11], [16, 11], [12, 12], [13, 12], [14, 12], [15, 12], [16, 12]]);
  const splitLinks = [linkBetween(parent, childW, 0), linkBetween(parent, childE, 0)];
  const splitSelected = new Set(splitLinks.map(l => l.id));
  const splitEvents = classifyEvents(0, 't0', 't1', true, splitLinks, splitSelected);
  assert.ok(splitEvents.some(e => e.kind === 'split' && e.actors.includes('P') && e.actors.includes('CW') && e.actors.includes('CE')));

  // 两个父区汇入一个子区 -> merge。
  const p1 = makeRegion('M1', 0, [[2, 2], [3, 2], [2, 3], [3, 3]]);
  const p2 = makeRegion('M2', 0, [[6, 2], [7, 2], [6, 3], [7, 3]]);
  const merged = makeRegion('M', 1, [[2, 2], [3, 2], [6, 2], [7, 2], [4, 2], [5, 2]]);
  const mergeLinks = [linkBetween(p1, merged, 0), linkBetween(p2, merged, 0)];
  const mergeEvents = classifyEvents(0, 't0', 't1', true, mergeLinks, new Set(mergeLinks.map(l => l.id)));
  assert.ok(mergeEvents.some(e => e.kind === 'merge' && e.actors.includes('M')));

  // 跨缺测桥接一律 unconfirmed，即使两端重叠很强。
  const gapA = makeRegion('GA', 2, [[10, 10], [11, 10], [10, 11], [11, 11]]);
  const gapB = makeRegion('GB', 4, [[10, 10], [11, 10], [10, 11], [11, 11]]);
  const gapLink = linkBetween(gapA, gapB, 2, { acrossGap: true, gapTimeIndices: [3], endpointMissing: ['LOST'] });
  const gapEvents = classifyEvents(2, 't2', 't4', false, [gapLink], new Set([gapLink.id]));
  assert.equal(gapEvents.length, 1);
  assert.equal(gapEvents[0].kind, 'unconfirmed');
  assert.ok(gapEvents[0].detail.includes('缺测'));
});

test('LineageStore 版本化保存：同身份幂等、异内容拒绝、可重新加载核对', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lineage-store-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundle = buildScenario();
  const { report } = trackLite(bundle);
  const store = new LineageStore(join(dir, 'runs'));
  const m1 = store.saveRun({ name: 'round1', report, dataset: bundle.rounds.v1, profile: bundle.profile });
  assert.equal(store.list().length, 1);
  const m1again = store.saveRun({ name: 'round1', report, dataset: bundle.rounds.v1, profile: bundle.profile });
  assert.equal(m1again.runId, m1.runId, '相同输入/选项重复保存应幂等');
  const loaded = store.loadReport('round1');
  assert.equal(loaded.dataHash, report.dataHash);
  assert.deepEqual(loaded.frames.map(f => f.regions.length), report.frames.map(f => f.regions.length));
  assert.throws(() => store.saveRun({ name: 'round1', report: { ...report, datasetId: 'other' }, dataset: bundle.rounds.v2, profile: bundle.profile }), /已存在/);
  const m2 = store.saveRun({ name: 'round2', report: trackLite(bundle, 'v2').report, dataset: bundle.rounds.v2, profile: bundle.profile });
  assert.equal(store.list().length, 2);
  assert.notEqual(m1.dataSha256, m2.dataSha256);
  // 旧版结论仍在。
  assert.equal(store.loadReport('round1').summary.gapBridges, 1);
});

test('CLI 提供 lineage-track / lineage-list / lineage-query 且可查询区域', t => {
  const dir = mkdtempSync(join(tmpdir(), 'lineage-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const bundle = buildScenario();
  const dataPath = join(dir, 'data.json');
  const profilePath = join(dir, 'profile.json');
  writeFileSync(dataPath, JSON.stringify(bundle.rounds.v1));
  writeFileSync(profilePath, JSON.stringify(bundle.profile));
  const cli = (...args: string[]) => spawnSync(process.execPath, ['dist/src/cli.js', ...args], { encoding: 'utf8' });
  const tracked = cli('lineage-track', '--data', dataPath, '--profile', profilePath,
    '--store', join(dir, 'runs'), '--name', 'cli1', '--move', '24');
  assert.equal(tracked.status, 0, tracked.stderr);
  const trackedJson = JSON.parse(tracked.stdout);
  assert.equal(trackedJson.manifest.name, 'cli1');
  assert.equal(trackedJson.summary.gapBridges, 1);
  const listed = cli('lineage-list', '--store', join(dir, 'runs'));
  assert.equal(listed.status, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout)[0].name, 'cli1');
  // 按坐标查询远侧 P 盆（T2 时 P 位于约 92.5,22.5）。
  const queried = cli('lineage-query', '--store', join(dir, 'runs'), '--name', 'cli1',
    '--time', bundle.times[2], '--x', '92.5', '--y', '22.5');
  assert.equal(queried.status, 0, queried.stderr);
  const q = JSON.parse(queried.stdout);
  assert.equal(q.region.id, '2-R1');
  assert.ok(q.interpretation.includes('P') === false || q.region.cells > 0);
  // 未知区域编号给出非零退出且不吞错。
  const bad = cli('lineage-query', '--store', join(dir, 'runs'), '--name', 'cli1', '--region', '99-R9');
  assert.notEqual(bad.status, 0);
});

function trackLite(bundle: ReturnType<typeof buildScenario>, round: 'v1' | 'v2' = 'v1') {
  return trackLineage({ dataset: bundle.rounds[round], profile: bundle.profile, options: bundle.options, now: '2026-12-06T08:00:00.000Z' });
}
