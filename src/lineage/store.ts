
import { existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync, fsyncSync, closeSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { atomic } from '../storage/reports.js';
import { hash, stable } from '../data/samples.js';
import type { Dataset, Model } from '../data/contract.js';
import { LINEAGE_VERSION, type LineageOptions, type LineageReport } from './types.js';

/** 原子写入二进制（PNG 等）：临时文件 + fsync + rename。 */
function atomicBuffer(path: string, content: Buffer): void {
  const file = resolve(path);
  const temp = file + '.' + randomUUID() + '.tmp';
  let fd: number | null = null;
  try {
    fd = openSync(temp, 'wx', 0o600);
    writeFileSync(fd, content);
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    renameSync(temp, file);
  } finally {
    if (fd !== null) closeSync(fd);
    if (existsSync(temp)) unlinkSync(temp);
  }
}

export interface RunManifest {
  kind: 'lineage-run';
  name: string;
  runId: string;
  createdAt: string;
  toolVersion: string;
  datasetId: string;
  dataSha256: string;
  profileId: string;
  profileSha256: string;
  optionsHash: string;
  identity: string;
  lineageSha256: string;
  times: string[];
  summary: LineageReport['summary'];
  artifacts: string[];
}

function sha256Text(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export class LineageStore {
  readonly root: string;
  constructor(path: string) {
    this.root = resolve(path);
    mkdirSync(this.root, { recursive: true });
  }

  private indexPath(): string {
    return join(this.root, 'index.json');
  }

  private runDir(name: string): string {
    // 名称已由 CLI/演示侧限制为安全标识；这里再做一次路径逃逸防护。
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(name)) {
      throw new Error('lineage-store · 运行名称无效：' + name);
    }
    return join(this.root, name);
  }

  list(): RunManifest[] {
    if (!existsSync(this.indexPath())) return [];
    const raw = JSON.parse(readFileSync(this.indexPath(), 'utf8')) as RunManifest[];
    return Array.isArray(raw) ? raw.sort((a, b) => a.name.localeCompare(b.name)) : [];
  }

  manifest(name: string): RunManifest | null {
    return this.list().find(item => item.name === name) ?? null;
  }

  /**
   * 保存一次追查运行。同名同输入/选项重复保存为幂等；同名不同内容默认拒绝，
   * 需要 `force` 显式替换（演示脚本每次重建输出目录，不受影响）。
   */
  saveRun(params: {
    name: string;
    report: LineageReport;
    dataset: Dataset;
    profile: Model;
    force?: boolean;
  }): RunManifest {
    const { name, report, dataset, profile } = params;
    const dir = this.runDir(name);
    const dataSha = hash(dataset);
    const profileSha = hash(profile);
    const optionsHash = hash(report.options);
    const identity = hash({ dataSha, profileSha, optionsHash, times: report.times });
    const prior = this.manifest(name);
    if (prior) {
      if (prior.identity === identity) {
        return prior;
      }
      if (!params.force) {
        throw new Error(`lineage-store · 运行 ${name} 已存在且输入/选项不同；请使用新名称或 --force 替换（旧版会被覆盖）`);
      }
      rmSync(dir, { recursive: true, force: true });
    }
    mkdirSync(dir, { recursive: true });

    const lineageBody = stable(report) + '\n';
    const lineageSha = sha256Text(lineageBody);
    const manifest: RunManifest = {
      kind: 'lineage-run',
      name,
      runId: identity.slice(0, 12),
      createdAt: report.createdAt,
      toolVersion: LINEAGE_VERSION,
      datasetId: dataset.id,
      dataSha256: dataSha,
      profileId: profile.id,
      profileSha256: profileSha,
      optionsHash,
      identity,
      lineageSha256: lineageSha,
      times: [...report.times],
      summary: report.summary,
      artifacts: [],
    };

    atomic(join(dir, 'lineage.json'), lineageBody);
    atomic(join(dir, 'input.dataset.json'), JSON.stringify(dataset, null, 2) + '\n');
    atomic(join(dir, 'input.profile.json'), JSON.stringify(profile, null, 2) + '\n');
    atomic(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

    const index = this.list().filter(item => item.name !== name);
    index.push(manifest);
    index.sort((a, b) => a.name.localeCompare(b.name));
    atomic(this.indexPath(), JSON.stringify(index, null, 2) + '\n');
    return manifest;
  }

  writeArtifact(name: string, relativeFile: string, content: string | Buffer): string {
    const dir = this.runDir(name);
    const target = join(dir, relativeFile);
    mkdirSync(join(target, '..'), { recursive: true });
    if (typeof content === 'string') {
      atomic(target, content);
    } else {
      atomicBuffer(target, content);
    }
    const manifest = this.manifest(name);
    if (manifest && !manifest.artifacts.includes(relativeFile)) {
      manifest.artifacts.push(relativeFile);
      manifest.artifacts.sort();
      atomic(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
      const index = this.list();
      const slot = index.find(item => item.name === name);
      if (slot) {
        slot.artifacts = manifest.artifacts;
        atomic(this.indexPath(), JSON.stringify(index, null, 2) + '\n');
      }
    }
    return target;
  }

  loadReport(name: string): LineageReport {
    const dir = this.runDir(name);
    const path = join(dir, 'lineage.json');
    if (!existsSync(path)) throw new Error('lineage-store · 缺少运行产物 ' + path);
    const report = JSON.parse(readFileSync(path, 'utf8')) as LineageReport;
    const manifest = this.manifest(name);
    if (manifest) {
      const actual = sha256Text(stable(report) + '\n');
      if (actual !== manifest.lineageSha256) {
        throw new Error(`lineage-store · ${name} 的 lineage.json 摘要不符，产物可能被改动`);
      }
    }
    return report;
  }

  runDirPath(name: string): string {
    return this.runDir(name);
  }
}

/** 供 CLI/演示解析选项覆盖。 */
export function parseOptionOverrides(flags: {
  cold?: number; z?: number; minimum?: number; diagonal?: boolean;
  move?: number; floor?: number; maxDegree?: number; gapRadius?: number; maxGapFrames?: number;
}): Partial<LineageOptions> {
  const options: Partial<LineageOptions> = {};
  if (flags.cold !== undefined) options.coldThresholdC = flags.cold;
  if (flags.z !== undefined) options.z = flags.z;
  if (flags.minimum !== undefined) options.minimumCells = flags.minimum;
  if (flags.diagonal !== undefined) options.diagonal = flags.diagonal;
  if (flags.move !== undefined) options.maxMoveKm = flags.move;
  if (flags.floor !== undefined) options.linkScoreFloor = flags.floor;
  if (flags.maxDegree !== undefined) options.maxDegree = flags.maxDegree;
  if (flags.gapRadius !== undefined) options.gapRadiusKm = flags.gapRadius;
  if (flags.maxGapFrames !== undefined) options.maxGapFrames = flags.maxGapFrames;
  return options;
}
