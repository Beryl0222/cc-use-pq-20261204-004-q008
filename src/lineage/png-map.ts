
import { deflateSync } from 'node:zlib';
import type { LineageReport } from './types.js';
import {
  HEADER_H,
  MARGIN_X,
  PANEL_H,
  PANEL_W,
  TOP,
  panelLayouts,
  regionAnchor,
  toPanelPoint,
  type CompositeAnnotation,
} from './map.js';

// 极简 5x7 点阵字体（每行 5 位，1 为墨点），仅覆盖图上 ASCII 标签所需字符。
const FONT: Record<string, string[]> = {
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01111'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '_': ['00000', '00000', '00000', '00000', '00000', '00000', '11111'],
  '.': ['00000', '00000', '00000', '00000', '00000', '00110', '00110'],
  ':': ['00000', '00110', '00110', '00000', '00110', '00110', '00000'],
  '/': ['00001', '00010', '00010', '00100', '01000', '01000', '10000'],
  '>': ['10000', '01000', '00100', '00010', '00100', '01000', '10000'],
  '<': ['00001', '00010', '00100', '01000', '00100', '00010', '00001'],
  '(': ['00010', '00100', '01000', '01000', '01000', '00100', '00010'],
  ')': ['01000', '00100', '00010', '00010', '00010', '00100', '01000'],
  '+': ['00000', '00100', '00100', '11111', '00100', '00100', '00000'],
  '=': ['00000', '00000', '11111', '00000', '11111', '00000', '00000'],
  '%': ['11001', '11010', '00010', '00100', '01000', '01011', '10011'],
  ',': ['00000', '00000', '00000', '00000', '00110', '00110', '01100'],
  '?': ['01110', '10001', '00001', '00110', '00100', '00000', '00100'],
  '!': ['00100', '00100', '00100', '00100', '00100', '00000', '00100'],
  "'": ['00100', '00100', '01000', '00000', '00000', '00000', '00000'],
};

type RGB = [number, number, number];

class Canvas {
  readonly pixels: Uint8Array;
  constructor(readonly width: number, readonly height: number, background: RGB = [255, 255, 255]) {
    this.pixels = new Uint8Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      this.pixels[i * 3] = background[0];
      this.pixels[i * 3 + 1] = background[1];
      this.pixels[i * 3 + 2] = background[2];
    }
  }

  setPixel(x: number, y: number, color: RGB): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const i = (y * this.width + x) * 3;
    this.pixels[i] = color[0];
    this.pixels[i + 1] = color[1];
    this.pixels[i + 2] = color[2];
  }

  rect(x: number, y: number, w: number, h: number, color: RGB): void {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.width, Math.round(x + w));
    const y1 = Math.min(this.height, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.setPixel(xx, yy, color);
    }
  }

  line(xStart: number, yStart: number, xEnd: number, yEnd: number, color: RGB, thickness = 1, dash: number[] = []): void {
    // 先把端点取整：Bresenham 每步按整数推进，否则浮点小数部分会让终止判断失效。
    let x0 = Math.round(xStart);
    let y0 = Math.round(yStart);
    const x1 = Math.round(xEnd);
    const y1 = Math.round(yEnd);
    const dx = Math.abs(x1 - x0);
    const dy = -Math.abs(y1 - y0);
    const sx = x0 < x1 ? 1 : -1;
    const sy = y0 < y1 ? 1 : -1;
    let err = dx + dy;
    let step = 0;
    const half = Math.floor(thickness / 2);
    for (;;) {
      const on = dash.length === 0 || (step % (dash[0] + dash[1])) < dash[0];
      if (on) {
        for (let oy = -half; oy <= thickness - 1 - half; oy++) {
          for (let ox = -half; ox <= thickness - 1 - half; ox++) this.setPixel(x0 + ox, y0 + oy, color);
        }
      }
      if (x0 === x1 && y0 === y1) break;
      const e2 = 2 * err;
      if (e2 >= dy) { err += dy; x0 += sx; }
      if (e2 <= dx) { err += dx; y0 += sy; }
      step++;
    }
  }

  /** 二次贝塞尔曲线（采样后逐段画线，支持按像素里程的虚线）；返回终点与末端切角。 */
  curve(x0: number, y0: number, cx: number, cy: number, x1: number, y1: number,
    color: RGB, thickness = 1, dash: number[] = []): { x: number; y: number; angle: number } {
    const segments = 64;
    const points: [number, number][] = [];
    for (let i = 0; i <= segments; i++) {
      const t = i / segments;
      const u = 1 - t;
      points.push([
        u * u * x0 + 2 * u * t * cx + t * t * x1,
        u * u * y0 + 2 * u * t * cy + t * t * y1,
      ]);
    }
    let traveled = 0;
    for (let i = 0; i < segments; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[i + 1];
      const segLen = Math.hypot(bx - ax, by - ay);
      const on = dash.length === 0 || (traveled % (dash[0] + dash[1])) < dash[0];
      if (on) this.line(ax, ay, bx, by, color, thickness);
      traveled += segLen;
    }
    const [ex, ey] = points[segments];
    const [px, py] = points[segments - 1];
    return { x: ex, y: ey, angle: Math.atan2(ey - py, ex - px) };
  }

  triangle(cx: number, cy: number, angle: number, size: number, color: RGB): void {
    const pts: [number, number][] = [];
    for (const [a, r] of [[angle, size], [angle + 2.5, size * 0.7], [angle - 2.5, size * 0.7]] as [number, number][]) {
      pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]);
    }
    const minY = Math.floor(Math.min(...pts.map(p => p[1])));
    const maxY = Math.ceil(Math.max(...pts.map(p => p[1])));
    for (let y = minY; y <= maxY; y++) {
      const intersections: number[] = [];
      for (let i = 0; i < 3; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % 3];
        if ((ay <= y && by > y) || (by <= y && ay > y)) {
          intersections.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
        }
      }
      intersections.sort((a, b) => a - b);
      if (intersections.length === 2) {
        for (let x = Math.floor(intersections[0]); x <= Math.ceil(intersections[1]); x++) this.setPixel(x, y, color);
      }
    }
  }

  text(x: number, y: number, value: string, color: RGB, scale = 1): number {
    let cursor = x;
    for (const raw of value.toUpperCase()) {
      const glyph = FONT[raw] ?? FONT['?'];
      for (let row = 0; row < 7; row++) {
        for (let col = 0; col < 5; col++) {
          if (glyph[row][col] === '1') this.rect(cursor + col * scale, y + row * scale, scale, scale, color);
        }
      }
      cursor += 6 * scale;
    }
    return cursor - x;
  }
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buffer.length; i++) {
    crc ^= buffer[i];
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const typeBuffer = Buffer.from(type, 'ascii');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuffer, data])));
  return Buffer.concat([length, typeBuffer, data, crc]);
}

function encodePng(canvas: Canvas): Buffer {
  const { width, height, pixels } = canvas;
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0;
    raw.set(pixels.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  }
  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const COLORS: Record<string, RGB> = {
  continue: [100, 116, 139],
  split: [234, 88, 12],
  merge: [22, 163, 74],
  unconfirmed: [217, 119, 6],
  birth: [124, 58, 237],
  confirmed: [29, 78, 216],
  possible: [125, 211, 252],
  ink: [15, 23, 42],
  muted: [100, 116, 139],
  panel: [241, 245, 249],
  border: [203, 213, 225],
  mapBg: [248, 250, 252],
  amber: [180, 83, 9],
};

function elevationColor(e: number | null): RGB {
  if (e === null) return [255, 255, 255];
  const t = Math.max(0, Math.min(1, (e - 60) / 760));
  const low: RGB = [240, 235, 220];
  const high: RGB = [176, 170, 152];
  return [
    Math.round(low[0] + (high[0] - low[0]) * t),
    Math.round(low[1] + (high[1] - low[1]) * t),
    Math.round(low[2] + (high[2] - low[2]) * t),
  ];
}

function asciiTime(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):/.exec(iso);
  return m ? `${m[2]}-${m[3]} ${m[4]}:${m[5]}` : iso;
}

/** 把合成图渲染为 PNG 字节（与 SVG 同布局的简化光栅版，标签为 ASCII）。 */
export function renderCompositePng(report: LineageReport, annotation: CompositeAnnotation = {}): Buffer {
  const { width, height, panels } = panelLayouts(report);
  const canvas = new Canvas(width, height);
  const labels = annotation.asciiLabels ?? {};
  const regionById = new Map(report.frames.flatMap(f => f.regions).map(r => [r.id, r]));

  canvas.text(MARGIN_X, 18, 'REGION LINEAGE COMPOSITE - COLD ZONES EVERY 6H', COLORS.ink, 2);
  canvas.text(MARGIN_X, 44, `DATA ${report.datasetId}  T=${report.times.length}  COLD<=${report.options.coldThresholdC}C  MOVE<=${report.options.maxMoveKm}KM  ${report.dataHash.slice(0, 10)}`, COLORS.muted, 1);

  report.frames.forEach((frame, i) => {
    const panel = panels[i];
    canvas.rect(panel.originX, TOP, PANEL_W, HEADER_H, COLORS.panel);
    canvas.rect(panel.originX, TOP, PANEL_W, 1, COLORS.border);
    canvas.text(panel.originX + 8, TOP + 4, `T${i} ${asciiTime(frame.time)} UTC`, COLORS.ink, 1);
    canvas.text(panel.originX + PANEL_W - 8 - (`REGIONS ${frame.regions.length} MISS ${frame.missingStations.length}`.length * 6), TOP + 4,
      `REGIONS ${frame.regions.length} MISS ${frame.missingStations.length}`, COLORS.muted, 1);

    const g = report.grid;
    const mapW = g.columns * g.dx * panel.scale;
    const mapH = g.rows * g.dy * panel.scale;
    canvas.rect(panel.mapX - 4, panel.mapY - 4, mapW + 8, mapH + 8, COLORS.mapBg);
    canvas.rect(panel.mapX - 4, panel.mapY - 4, mapW + 8, 1, COLORS.border);
    canvas.rect(panel.mapX - 4, panel.mapY + mapH + 3, mapW + 8, 1, COLORS.border);

    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.columns; c++) {
        const idx = r * g.columns + c;
        const x = panel.mapX + c * g.dx * panel.scale;
        const y = panel.mapY + (g.rows - 1 - r) * g.dy * panel.scale;
        const size = g.dx * panel.scale + 0.6;
        canvas.rect(x, y, size, size, elevationColor(g.terrain[idx]));
      }
    }

    for (const ghost of annotation.ghostRegions ?? []) {
      if (ghost.timeIndex !== i) continue;
      for (const idx of ghost.indices) {
        const c = idx % g.columns;
        const r = Math.floor(idx / g.columns);
        const x = panel.mapX + c * g.dx * panel.scale;
        const y = panel.mapY + (g.rows - 1 - r) * g.dy * panel.scale;
        const s = g.dx * panel.scale + 0.8;
        // 虚线描边用四个短边模拟。
        canvas.line(x, y, x + s, y, COLORS.unconfirmed, 1, [2, 2]);
        canvas.line(x, y + s, x + s, y + s, COLORS.unconfirmed, 1, [2, 2]);
        canvas.line(x, y, x, y + s, COLORS.unconfirmed, 1, [2, 2]);
        canvas.line(x + s, y, x + s, y + s, COLORS.unconfirmed, 1, [2, 2]);
      }
    }

    for (const region of frame.regions) {
      for (let k = 0; k < region.indices.length; k++) {
        const idx = region.indices[k];
        const c = idx % g.columns;
        const r = Math.floor(idx / g.columns);
        const x = panel.mapX + c * g.dx * panel.scale;
        const y = panel.mapY + (g.rows - 1 - r) * g.dy * panel.scale;
        const size = g.dx * panel.scale + 0.6;
        canvas.rect(x, y, size, size, region.grades[k] === 'confirmed' ? COLORS.confirmed : COLORS.possible);
      }
      const anchor = regionAnchor(panel, report, region);
      const label = labels[region.id] ?? region.id;
      const tw = label.length * 6;
      // 白底描边效果：先画白色偏移字再画深色字。
      canvas.text(anchor.x - tw / 2 + 1, anchor.y - 3 + 1, label, [255, 255, 255], 1);
      canvas.text(anchor.x - tw / 2, anchor.y - 3, label, COLORS.ink, 1);
    }

    for (const marker of annotation.markers ?? []) {
      if (marker.timeIndex !== i) continue;
      const p = marker.index !== undefined
        ? toPanelPoint(panel, report, g.x + (marker.index % g.columns) * g.dx, g.y + Math.floor(marker.index / g.columns) * g.dy)
        : toPanelPoint(panel, report, marker.x ?? 0, marker.y ?? 0);
      const color = marker.kind === 'birth' ? COLORS.birth : COLORS.amber;
      if (marker.kind === 'birth') drawStar(canvas, p.x, p.y - 12, 7, 3, color);
      const rawText = marker.asciiText ?? marker.text;
      const text = rawText.replace(/[^\x20-\x7E]/g, '?');
      canvas.text(Math.min(p.x + 8, panel.originX + PANEL_W - text.length * 6) - text.length * 6, Math.max(p.y - 12, TOP + HEADER_H + 10), text, color, 1);
    }
  });

  // 箭头（与 SVG 相同的二次弯曲控制点）。
  for (const edge of report.graph.edges) {
    const from = regionById.get(edge.from);
    const to = regionById.get(edge.to);
    if (!from || !to) continue;
    const a = regionAnchor(panels[from.timeIndex], report, from);
    const b = regionAnchor(panels[to.timeIndex], report, to);
    const color = COLORS[edge.relation] ?? COLORS.ink;
    const thickness = edge.relation === 'split' || edge.relation === 'merge' ? 3 : 2;
    const dash = edge.acrossGap || edge.relation === 'unconfirmed' ? [5, 3] : [];
    const midX = (a.x + b.x) / 2;
    const midY = (a.y + b.y) / 2;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    const bend = Math.min(34, len * 0.18) * (edge.relation === 'split' ? (to.ordinal % 2 === 0 ? 1 : -1) : 1);
    const cx = midX + (-dy / len) * bend;
    const cy = midY + (dx / len) * bend;
    const end = canvas.curve(a.x, a.y, cx, cy, b.x, b.y, color, thickness, dash);
    canvas.triangle(end.x - Math.cos(end.angle) * 4, end.y - Math.sin(end.angle) * 4, end.angle, 6, color);
  }

  // 图例。
  const ly = height - 44;
  canvas.rect(MARGIN_X, ly - 12, width - MARGIN_X * 2, 30, [248, 250, 252]);
  canvas.rect(MARGIN_X, ly - 12, width - MARGIN_X * 2, 1, COLORS.border);
  let lx = MARGIN_X + 12;
  const items: [string, RGB, 'line' | 'dash' | 'rect' | 'star'][] = [
    ['CONTINUE', COLORS.continue, 'line'],
    ['SPLIT', COLORS.split, 'line'],
    ['MERGE', COLORS.merge, 'line'],
    ['GAP-UNCONFIRMED', COLORS.unconfirmed, 'dash'],
    ['CONFIRMED', COLORS.confirmed, 'rect'],
    ['POSSIBLE', COLORS.possible, 'rect'],
    ['NEW-BIRTH', COLORS.birth, 'star'],
  ];
  for (const [text, color, shape] of items) {
    if (shape === 'line' || shape === 'dash') {
      canvas.line(lx, ly, lx + 24, ly, color, 2, shape === 'dash' ? [4, 3] : []);
      canvas.triangle(lx + 26, ly, 0, 5, color);
      lx += 32;
    } else if (shape === 'rect') {
      canvas.rect(lx, ly - 7, 13, 13, color);
      lx += 18;
    } else {
      drawStar(canvas, lx + 7, ly, 7, 3, color);
      lx += 18;
    }
    canvas.text(lx, ly - 3, text, COLORS.ink, 1);
    lx += text.length * 6 + 18;
  }
  const note = report.summary.ambiguousBoundaries > 0
    ? 'TIED OPTIMAL MATCHINGS KEPT AS ALTERNATIVES; PROXIMITY ALONE NEVER MERGES REGIONS.'
    : 'OVERLAP = SHARED COLD CELLS; SPLIT-THEN-MERGE ORIGIN CELLS COUNTED ONCE.';
  canvas.text(MARGIN_X + 12, height - 10, note, COLORS.muted, 1);

  return encodePng(canvas);
}

function drawStar(canvas: Canvas, cx: number, cy: number, outer: number, inner: number, color: RGB): void {
  const points: [number, number][] = [];
  for (let i = 0; i < 10; i++) {
    const radius = i % 2 === 0 ? outer : inner;
    const angle = -Math.PI / 2 + (i * Math.PI) / 5;
    points.push([cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius]);
  }
  const minY = Math.floor(Math.min(...points.map(p => p[1])));
  const maxY = Math.ceil(Math.max(...points.map(p => p[1])));
  for (let y = minY; y <= maxY; y++) {
    const xs: number[] = [];
    for (let i = 0; i < 10; i++) {
      const [ax, ay] = points[i];
      const [bx, by] = points[(i + 1) % 10];
      if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
    }
    xs.sort((a, b) => a - b);
    for (let i = 0; i + 1 < xs.length; i += 2) {
      for (let x = Math.floor(xs[i]); x <= Math.ceil(xs[i + 1]); x++) canvas.setPixel(x, y, color);
    }
  }
}
