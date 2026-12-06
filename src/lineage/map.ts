
import type { LineageReport, RegionRecord } from './types.js';

export interface GhostRegion {
  timeIndex: number;
  indices: number[];
  stroke?: string;
  label?: string;
}

export interface MapMarker {
  timeIndex: number;
  /** 格点偏移；与 x/y 二选一。 */
  index?: number;
  x?: number;
  y?: number;
  kind: 'birth' | 'gap' | 'note';
  text: string;
  /** PNG 点阵版使用的 ASCII 文本。 */
  asciiText?: string;
  color?: string;
}

export interface CompositeAnnotation {
  /** regionId -> 图上短标签（SVG 可含中文）。 */
  labels?: Record<string, string>;
  /** PNG 光栅版使用的 ASCII 标签（无字体回退）。 */
  asciiLabels?: Record<string, string>;
  ghostRegions?: GhostRegion[];
  markers?: MapMarker[];
  title?: string;
  subtitle?: string;
  legendNote?: string;
}

const RELATION_COLOR: Record<string, string> = {
  continue: '#64748b',
  split: '#ea580c',
  merge: '#16a34a',
  unconfirmed: '#d97706',
  birth: '#7c3aed',
  death: '#9f1239',
};

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function formatTime(iso: string): string {
  // 输入为精确秒 UTC：2026-12-04T06:00:00Z -> 12-04 06:00 UTC
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):/.exec(iso);
  if (!m) return iso;
  return `${m[2]}-${m[3]} ${m[4]}:${m[5]} UTC`;
}

function elevationColor(e: number | null): string {
  if (e === null) return '#ffffff';
  const t = Math.max(0, Math.min(1, (e - 60) / 760));
  const low = [240, 235, 220];
  const high = [176, 170, 152];
  const rgb = low.map((v, i) => Math.round(v + (high[i] - v) * t));
  return `rgb(${rgb[0]},${rgb[1]},${rgb[2]})`;
}

interface PanelLayout {
  index: number;
  originX: number;
  originY: number;
  mapX: number;
  mapY: number;
  scale: number;
}

export const PANEL_W = 292;
export const PANEL_H = 208;
export const GAP_X = 64;
export const MARGIN_X = 28;
export const TOP = 78;
export const HEADER_H = 30;
export const BOTTOM = 78;

export function panelLayouts(report: LineageReport): { width: number; height: number; panels: PanelLayout[] } {
  const count = report.times.length;
  const width = MARGIN_X * 2 + count * PANEL_W + (count - 1) * GAP_X;
  const height = TOP + HEADER_H + PANEL_H + BOTTOM;
  const panels: PanelLayout[] = [];
  for (let i = 0; i < count; i++) {
    const originX = MARGIN_X + i * (PANEL_W + GAP_X);
    const originY = TOP + HEADER_H;
    const g = report.grid;
    const domainW = g.columns * g.dx;
    const domainH = g.rows * g.dy;
    const scale = Math.min((PANEL_W - 18) / domainW, (PANEL_H - 18) / domainH);
    const mapW = domainW * scale;
    const mapH = domainH * scale;
    const mapX = originX + (PANEL_W - mapW) / 2;
    const mapY = originY + (PANEL_H - mapH) / 2;
    panels.push({ index: i, originX, originY: TOP, mapX, mapY, scale });
  }
  return { width, height, panels };
}

export function toPanelPoint(panel: PanelLayout, report: LineageReport, xKm: number, yKm: number): { x: number; y: number } {
  const g = report.grid;
  return {
    x: panel.mapX + (xKm - g.x) * panel.scale,
    y: panel.mapY + (g.rows * g.dy - (yKm - g.y)) * panel.scale,
  };
}

export function regionAnchor(panel: PanelLayout, report: LineageReport, region: RegionRecord): { x: number; y: number } {
  return toPanelPoint(panel, report, region.centroid.x, region.centroid.y);
}

/** 渲染多时次合成图（自包含 SVG，无外部依赖）。 */
export function renderCompositeSvg(report: LineageReport, annotation: CompositeAnnotation = {}): string {
  const { width, height, panels } = panelLayouts(report);
  const labels = annotation.labels ?? {};
  const regionById = new Map<string, RegionRecord>();
  for (const frame of report.frames) for (const region of frame.regions) regionById.set(region.id, region);

  const defs: string[] = [];
  for (const [key, color] of Object.entries(RELATION_COLOR)) {
    defs.push(`<marker id="arrow-${key}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">`
      + `<path d="M0,0 L10,5 L0,10 z" fill="${color}"/></marker>`);
  }

  const parts: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="'Noto Sans CJK SC','Source Han Sans SC','Microsoft YaHei',PingFang SC,Arial,sans-serif">`,
    `<rect width="${width}" height="${height}" fill="#ffffff"/>`,
    `<defs>${defs.join('')}</defs>`,
  ];

  const title = annotation.title ?? '降温区多时次来路合成图（连续时刻 · 每 6 小时）';
  parts.push(`<text x="${MARGIN_X}" y="34" font-size="22" font-weight="700" fill="#0f172a">${escapeXml(title)}</text>`);
  const subtitle = annotation.subtitle
    ?? `资料 ${report.datasetId} · ${report.times.length} 个时刻 · 冷阈值 ${report.options.coldThresholdC}℃ · 允许移动 ${report.options.maxMoveKm} km/时段 · 数据摘要 ${report.dataHash.slice(0, 12)}`;
  parts.push(`<text x="${MARGIN_X}" y="56" font-size="12.5" fill="#475569">${escapeXml(subtitle)}</text>`);

  // 面板与底图。
  report.frames.forEach((frame, i) => {
    const panel = panels[i];
    parts.push(`<g id="panel-${i}">`);
    parts.push(`<rect x="${panel.originX}" y="${panel.originY}" width="${PANEL_W}" height="${HEADER_H}" rx="6" fill="#f1f5f9" stroke="#cbd5e1"/>`);
    parts.push(`<text x="${panel.originX + 10}" y="${panel.originY + 20}" font-size="14" font-weight="700" fill="#0f172a">T${i} · ${escapeXml(formatTime(frame.time))}</text>`);
    parts.push(`<text x="${panel.originX + PANEL_W - 10}" y="${panel.originY + 20}" font-size="11.5" text-anchor="end" fill="#64748b">${frame.regions.length} 个冷区 · 缺站 ${frame.missingStations.length}</text>`);
    const mapTop = panel.mapY - 4;
    const mapW = report.grid.columns * report.grid.dx * panel.scale;
    const mapH = report.grid.rows * report.grid.dy * panel.scale;
    parts.push(`<rect x="${panel.mapX - 4}" y="${mapTop}" width="${mapW + 8}" height="${mapH + 8}" rx="4" fill="#f8fafc" stroke="#cbd5e1"/>`);

    // 地形底色（按海拔晕渲）。
    const g = report.grid;
    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.columns; c++) {
        const idx = r * g.columns + c;
        const elev = g.terrain[idx];
        const x = panel.mapX + c * g.dx * panel.scale;
        const y = panel.mapY + (g.rows - 1 - r) * g.dy * panel.scale;
        const size = g.dx * panel.scale + 0.4;
        parts.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${size.toFixed(2)}" height="${size.toFixed(2)}" fill="${elevationColor(elev)}" opacity="0.85"/>`);
      }
    }

    // 缺测足迹的 ghost 轮廓（跨轮注记用）。
    for (const ghost of annotation.ghostRegions ?? []) {
      if (ghost.timeIndex !== i) continue;
      for (const idx of ghost.indices) {
        const c = idx % g.columns;
        const r = Math.floor(idx / g.columns);
        const x = panel.mapX + c * g.dx * panel.scale;
        const y = panel.mapY + (g.rows - 1 - r) * g.dy * panel.scale;
        const size = g.dx * panel.scale + 0.6;
        parts.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${size.toFixed(2)}" height="${size.toFixed(2)}" fill="none" stroke="${ghost.stroke ?? '#d97706'}" stroke-width="1.4" stroke-dasharray="3 2"/>`);
      }
      if (ghost.label) {
        const anchor = toPanelPoint(panel, report, g.x + (ghost.indices[0] % g.columns) * g.dx,
          g.y + Math.floor(ghost.indices[0] / g.columns) * g.dy);
        parts.push(`<text x="${anchor.x}" y="${anchor.y - 6}" font-size="11" font-weight="700" fill="#b45309" stroke="#fff" stroke-width="3" paint-order="stroke">${escapeXml(ghost.label)}</text>`);
      }
    }

    // 冷区格点。
    for (const region of frame.regions) {
      for (let k = 0; k < region.indices.length; k++) {
        const idx = region.indices[k];
        const grade = region.grades[k];
        const c = idx % g.columns;
        const r = Math.floor(idx / g.columns);
        const x = panel.mapX + c * g.dx * panel.scale;
        const y = panel.mapY + (g.rows - 1 - r) * g.dy * panel.scale;
        const size = g.dx * panel.scale + 0.5;
        const fill = grade === 'confirmed' ? '#1d4ed8' : '#7dd3fc';
        const opacity = grade === 'confirmed' ? 0.92 : 0.8;
        parts.push(`<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${size.toFixed(2)}" height="${size.toFixed(2)}" fill="${fill}" opacity="${opacity}"${grade === 'possible' ? ' stroke="#0369a1" stroke-width="0.5"' : ''}/>`);
      }
      const anchor = regionAnchor(panel, report, region);
      const label = labels[region.id] ?? region.id;
      parts.push(`<text x="${anchor.x.toFixed(1)}" y="${(anchor.y + 4).toFixed(1)}" text-anchor="middle" font-size="12.5" font-weight="800" fill="#0b1b3f" stroke="#ffffff" stroke-width="3.2" paint-order="stroke">${escapeXml(label)}</text>`);
    }

    // 标记（新生 / 缺口说明）。
    for (const marker of annotation.markers ?? []) {
      if (marker.timeIndex !== i) continue;
      let p: { x: number; y: number };
      if (marker.index !== undefined) {
        const idx = marker.index;
        p = toPanelPoint(panel, report, g.x + (idx % g.columns) * g.dx, g.y + Math.floor(idx / g.columns) * g.dy);
      } else {
        p = toPanelPoint(panel, report, marker.x ?? 0, marker.y ?? 0);
      }
      const color = marker.color ?? (marker.kind === 'birth' ? '#7c3aed' : '#d97706');
      if (marker.kind === 'birth') {
        const star = starPath(p.x, p.y - 12, 7, 3);
        parts.push(`<path d="${star}" fill="${color}" stroke="#fff" stroke-width="1.2"/>`);
      }
      parts.push(`<text x="${Math.min(p.x + 8, panel.originX + PANEL_W - 4)}" y="${Math.max(p.y - 10, panel.originY + HEADER_H + 12)}" text-anchor="end" font-size="11.5" font-weight="700" fill="${color}" stroke="#fff" stroke-width="3" paint-order="stroke">${escapeXml(marker.text)}</text>`);
    }
    parts.push('</g>');
  });

  // 来路箭头（在面板之上绘制）。
  parts.push('<g id="lineage-arrows" fill="none">');
  for (const edge of report.graph.edges) {
    const from = regionById.get(edge.from);
    const to = regionById.get(edge.to);
    if (!from || !to) continue;
    const pFrom = panels[from.timeIndex];
    const pTo = panels[to.timeIndex];
    const a = regionAnchor(pFrom, report, from);
    const b = regionAnchor(pTo, report, to);
    const color = RELATION_COLOR[edge.relation] ?? '#334155';
    const width = edge.relation === 'split' || edge.relation === 'merge' ? 2.8 : edge.acrossGap ? 2.2 : 1.7;
    const dash = edge.acrossGap || edge.relation === 'unconfirmed' ? ' stroke-dasharray="7 4"' : '';
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const bend = Math.min(34, len * 0.18) * (edge.relation === 'split' ? (to.ordinal % 2 === 0 ? 1 : -1) : 1);
    const cx = midX + (-dy / len) * bend;
    const cy = midY + (dx / len) * bend;
    const d = `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`;
    parts.push(`<path d="${d}" stroke="${color}" stroke-width="${width}"${dash} opacity="0.9" marker-end="url(#arrow-${edge.relation})"/>`);
  }
  parts.push('</g>');

  // 图例。
  const legendY = height - 40;
  parts.push(`<rect x="${MARGIN_X}" y="${legendY - 16}" width="${width - MARGIN_X * 2}" height="34" rx="6" fill="#f8fafc" stroke="#e2e8f0"/>`);
  const legendItems: [string, string, string][] = [
    ['#64748b', '继续', 'line'],
    ['#ea580c', '分裂', 'line'],
    ['#16a34a', '合并', 'line'],
    ['#d97706', '无法确认/缺测桥接', 'dash'],
    ['#1d4ed8', '确认冷格', 'rect'],
    ['#7dd3fc', '仅可能降温格', 'rect'],
    ['#7c3aed', '真实新生', 'star'],
  ];
  let lx = MARGIN_X + 16;
  for (const [color, text, shape] of legendItems) {
    if (shape === 'line' || shape === 'dash') {
      parts.push(`<line x1="${lx}" y1="${legendY}" x2="${lx + 26}" y2="${legendY}" stroke="${color}" stroke-width="3"${shape === 'dash' ? ' stroke-dasharray="6 3"' : ''} marker-end="url(#arrow-${text === '继续' ? 'continue' : text === '分裂' ? 'split' : text === '合并' ? 'merge' : 'unconfirmed'})"/>`);
    } else if (shape === 'rect') {
      parts.push(`<rect x="${lx}" y="${legendY - 7}" width="14" height="14" fill="${color}" opacity="0.9"/>`);
      lx += 20;
    } else {
      parts.push(`<path d="${starPath(lx + 8, legendY, 7, 3)}" fill="${color}"/>`);
      lx += 20;
    }
    parts.push(`<text x="${lx + 30}" y="${legendY + 4}" font-size="12.5" fill="#334155">${escapeXml(text)}</text>`);
    lx += 30 + text.length * 13 + 22;
  }
  const note = annotation.legendNote
    ?? (report.summary.ambiguousBoundaries > 0
      ? '存在多个总分相同的最优匹配：并列来路全部保留，同分不等于唯一答案；距离近本身不合并不同冷区。'
      : '重叠量为共同冷格计数；分裂后再汇合时同一原部分只计一次。');
  parts.push(`<text x="${MARGIN_X + 16}" y="${height - 8}" font-size="11.5" fill="#64748b">${escapeXml(note)}</text>`);

  parts.push('</svg>');
  return parts.join('\n');
}

function starPath(cx: number, cy: number, outer: number, inner: number): string {
  const points: string[] = [];
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    points.push(`${(cx + Math.cos(angle) * radius).toFixed(1)},${(cy + Math.sin(angle) * radius).toFixed(1)}`);
  }
  return `M ${points.join(' L ')} Z`;
}
