#!/usr/bin/env node
/**
 * Rich, token-budgeted funscript preview built on the pinned @eroscripts/funlib SVG renderer.
 *
 * The long range is tiled into rows (chapter bar + funlib title/heatmap/speed-coloured line) and each
 * row gets what funlib alone lacks: absolute time ruler, position grid, chapter boundaries, action
 * dots, local extreme values and an optional "before" overlay. Rows are grouped into a few PNG pages
 * with a fixed pixel budget so one call never costs more than a couple of thousand image tokens.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import sharp from 'sharp';
import { analyzeRange } from './analyze_funscript.mjs';
import { channels, clippedScript, durationMs, readJson, writeNew } from './funlib_tool.mjs';

const { svgDefaultOptions, toSvgG, getChapterBarHeight } = await import('@eroscripts/funlib/rendering/svg');
const { speedToHexCached } = await import('@eroscripts/funlib/utils/converter');

const PRESETS = { overview: 10, normal: 40, fine: 120 }; // horizontal pixels per second
const NICE_ROW_S = [5, 8, 10, 12, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 600, 900, 1200, 1800, 3600];
const NICE_TICK_S = [0.1, 0.25, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 1800];
const LEFT = 40;   // position-label column
const RULER = 15;  // time ruler under each graph
const GAP = 6;
const FOOTER = 20;
const MAX_IMAGE_SIDE = 1500; // models downscale beyond ~1568 px per side; stay below it

const esc = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function formatTime(ms, decimals = 0) {
  const sign = ms < 0 ? '-' : '';
  const total = Math.abs(ms) / 1000;
  const minutes = Math.floor(total / 60);
  const seconds = total - minutes * 60;
  const text = decimals ? seconds.toFixed(decimals).padStart(decimals + 3, '0') : String(Math.floor(seconds)).padStart(2, '0');
  return `${sign}${minutes}:${text}`;
}

/** Accepts `90`, `90s`, `1:30`, `1:30.5`, `01:02:03.250`, `90000ms`. Plain numbers are seconds. */
export function parseTime(text) {
  const value = String(text).trim();
  if (/^\d+(\.\d+)?ms$/i.test(value)) return Math.round(parseFloat(value));
  if (/^\d+(\.\d+)?s?$/i.test(value)) return Math.round(parseFloat(value) * 1000);
  const parts = value.split(':').map(Number);
  if (parts.length < 2 || parts.length > 3 || parts.some(part => !Number.isFinite(part) || part < 0)) {
    throw new Error(`Invalid time: ${text}`);
  }
  return Math.round(parts.reduce((total, part) => total * 60 + part, 0) * 1000);
}

export function tickStep(secondsPerPixel, minPixels = 62) {
  return NICE_TICK_S.find(step => step / secondsPerPixel >= minPixels) ?? NICE_TICK_S.at(-1);
}

export function planRows(startMs, endMs, { width, detail, rowSeconds, rowsPerImage, maxPages }) {
  const graphWidth = width - LEFT;
  const spanS = (endMs - startMs) / 1000;
  const fit = seconds => Math.ceil(spanS / seconds);
  const nice = seconds => NICE_ROW_S.find(value => value >= seconds) ?? Math.ceil(seconds);
  let rowS;
  let chosen = detail;
  if (rowSeconds) rowS = rowSeconds;
  else if (detail) rowS = nice(graphWidth / PRESETS[detail]);
  else {
    // Finest preset that still fits the page budget.
    chosen = 'overview';
    for (const name of ['fine', 'normal', 'overview']) {
      if (fit(nice(graphWidth / PRESETS[name])) <= rowsPerImage * maxPages) { chosen = name; break; }
    }
    rowS = nice(graphWidth / PRESETS[chosen]);
  }
  // A range that cannot fit the budget keeps its page limit by widening the rows, never by adding images.
  const minimumRowS = spanS / (rowsPerImage * maxPages);
  const widened = rowS < minimumRowS;
  if (widened) rowS = Math.ceil(minimumRowS);
  const rowMs = Math.round(rowS * 1000);
  const rows = [];
  for (let at = startMs; at < endMs; at += rowMs) rows.push([at, Math.min(endMs, at + rowMs)]);
  // Merge a sliver (< 15 % of a row) into the previous row so the last strip is not almost empty.
  if (rows.length > 1 && rows.at(-1)[1] - rows.at(-1)[0] < rowMs * 0.15) {
    const last = rows.pop();
    rows.at(-1)[1] = last[1];
  }
  return { rows, rowMs, detail: chosen, widened, pxPerSecond: graphWidth / (rowMs / 1000) };
}

function lineSpeedColor(unitsPerSecond) { return speedToHexCached(unitsPerSecond); }

function renderRow(raw, before, [start, end], index, o) {
  const view = clippedScript(raw, start, end);
  const graphWidth = o.width - LEFT;
  const spanMs = end - start;
  const ops = { ...svgDefaultOptions, width: o.width, height: o.graphBlock, durationMs: spanMs,
    iconWidth: LEFT, iconSpacing: 0, lineWidth: o.lineWidth, mergeLimit: 0, normalize: false,
    titleSeparateLine: false, titleEllipsis: true, showChapters: true, chapterHeight: 11,
    title: `${formatTime(start, 1)} – ${formatTime(end, 1)}`, icon: '' };
  const barHeight = getChapterBarHeight(view, ops);
  const graphTop = barHeight + ops.titleHeight;
  const graphHeight = o.graphBlock - ops.titleHeight;
  const total = barHeight + o.graphBlock + RULER;
  const x = at => LEFT + (at - start) / spanMs * (graphWidth - 2 * o.lineWidth) + o.lineWidth;
  const y = pos => graphTop + (100 - pos) * (graphHeight - 2 * o.lineWidth) / 100 + o.lineWidth;
  let svg = toSvgG(view, ops, { transform: 'translate(0, 0)', onDoubleTitle: () => {}, chapterBarHeight: barHeight });

  const over = [];
  const secondsPerPixel = spanMs / 1000 / graphWidth;
  const step = tickStep(secondsPerPixel);
  const stepMs = Math.round(step * 1000);
  const decimals = step < 1 ? (step < 0.25 ? 2 : 1) : 0;
  for (const level of [0, 25, 50, 75, 100]) {
    over.push(`<line x1="${LEFT}" x2="${o.width}" y1="${y(level).toFixed(1)}" y2="${y(level).toFixed(1)}" stroke="#000" stroke-opacity="${level % 50 ? 0.07 : 0.16}" stroke-width="0.7"/>`);
    over.push(`<text x="${LEFT - 4}" y="${(y(level) + (level === 100 ? 8 : level === 0 ? -1 : 3)).toFixed(1)}" font-size="9" font-family="Arial" text-anchor="end" fill="#333">${level}</text>`);
  }
  for (let t = Math.ceil(start / stepMs) * stepMs; t <= end; t += stepMs) {
    const tx = x(t).toFixed(1);
    over.push(`<line x1="${tx}" x2="${tx}" y1="${graphTop}" y2="${graphTop + graphHeight + 3}" stroke="#000" stroke-opacity="0.1" stroke-width="0.7"/>`);
    over.push(`<text x="${tx}" y="${graphTop + graphHeight + 12}" font-size="9" font-family="Arial" text-anchor="${x(t) > o.width - 16 ? 'end' : 'middle'}" fill="#222">${formatTime(t, decimals)}</text>`);
  }
  for (const chapter of view.metadata.chapters) {
    for (const edge of [chapter.startAt, chapter.endAt]) {
      if (edge <= 0 || edge >= spanMs) continue;
      const cx = x(start + edge).toFixed(1);
      over.push(`<line x1="${cx}" x2="${cx}" y1="${graphTop}" y2="${graphTop + graphHeight}" stroke="#a02060" stroke-opacity="0.45" stroke-dasharray="4 3" stroke-width="1"/>`);
    }
  }
  if (before) {
    const rows = clippedActionsForPath(before, start, end);
    over.push(`<polyline fill="none" stroke="#444" stroke-opacity="0.75" stroke-dasharray="4 2" stroke-width="1" points="${rows.map(a => `${x(a.at).toFixed(1)},${y(a.pos).toFixed(1)}`).join(' ')}"/>`);
  }
  const inside = o.actions.filter(a => a.at >= start && a.at <= end);
  const showDots = inside.length > 0 && graphWidth / inside.length >= 5;
  if (showDots) {
    let lastLabelX = -Infinity;
    inside.forEach((a, i) => {
      const px = x(a.at);
      over.push(`<circle cx="${px.toFixed(1)}" cy="${y(a.pos).toFixed(1)}" r="1.9" fill="#fff" stroke="#111" stroke-width="0.8"/>`);
      const prev = inside[i - 1]?.pos, next = inside[i + 1]?.pos;
      const peak = (prev === undefined || a.pos > prev) && (next === undefined || a.pos >= next);
      const valley = (prev === undefined || a.pos < prev) && (next === undefined || a.pos <= next);
      if (o.labels && (peak || valley) && px - lastLabelX >= 20) {
        lastLabelX = px;
        const ty = peak ? Math.max(graphTop + 8, y(a.pos) - 4) : Math.min(graphTop + graphHeight - 2, y(a.pos) + 10);
        over.push(`<text x="${px.toFixed(1)}" y="${ty.toFixed(1)}" font-size="8.5" font-family="Arial" text-anchor="middle" fill="#000" stroke="#fff" stroke-width="2.4" paint-order="stroke">${Math.round(a.pos)}</text>`);
      }
    });
  }
  svg += `\n<g>${over.join('')}</g>`;
  const metrics = analyzeRange(o.actions, start, end, 100, 5);
  return { svg, height: total, showDots, inside: inside.length,
    stats: { index: index + 1, start_ms: start, end_ms: end, actions: inside.length,
      vavg: Math.round(metrics.speed_mm_s.average), v95: Math.round(metrics.speed_mm_s.p95),
      vmax: Math.round(metrics.speed_mm_s.max), pos_min: Math.round(metrics.position.min),
      pos_max: Math.round(metrics.position.max) } };
}

function clippedActionsForPath(source, start, end) {
  const rows = channels(source)[0][1].actions;
  const inside = rows.filter(a => a.at > start && a.at < end);
  const at = time => {
    if (time <= rows[0].at) return rows[0].pos;
    if (time >= rows.at(-1).at) return rows.at(-1).pos;
    let low = 0, high = rows.length - 1;
    while (high - low > 1) { const mid = (low + high) >> 1; if (rows[mid].at <= time) low = mid; else high = mid; }
    const a = rows[low], b = rows[high];
    return a.pos + (b.pos - a.pos) * (time - a.at) / (b.at - a.at);
  };
  return [{ at: start, pos: at(start) }, ...inside, { at: end, pos: at(end) }];
}

function legend(width, y, text) {
  const speeds = [0, 50, 100, 200, 300, 400];
  const blocks = speeds.map((speed, i) => `<rect x="${LEFT + i * 46}" y="${y + 4}" width="44" height="9" fill="${lineSpeedColor(speed)}"/>`
    + `<text x="${LEFT + i * 46 + 22}" y="${y + 12}" font-size="8" font-family="Arial" text-anchor="middle" fill="#000">${speed === 400 ? '400+' : speed}</text>`).join('');
  return `${blocks}<text x="${LEFT + speeds.length * 46 + 8}" y="${y + 12}" font-size="9.5" font-family="Arial" fill="#222">${esc(text)}</text>`;
}

export function buildView(raw, options = {}) {
  const o = { width: 1300, graphBlock: 118, rowsPerImage: 5, maxPages: 2, lineWidth: 1.3, labels: true, ...options };
  if (!Number.isInteger(o.width) || o.width < 600 || o.width > MAX_IMAGE_SIDE) throw new Error(`width must be 600..${MAX_IMAGE_SIDE}`);
  if (!Number.isInteger(o.graphBlock) || o.graphBlock < 60 || o.graphBlock > 400) throw new Error('row height must be 60..400');
  const rows = channels(raw);
  const channel = o.channel ?? 'stroke';
  const pick = rows.find(([name]) => name === channel);
  if (!pick) throw new Error(`Missing channel ${channel}; available: ${rows.map(([name]) => name).join(', ')}`);
  // Render the chosen channel as the main axis (keeps chapters, drops the others).
  const main = channel === 'stroke' ? raw : { ...structuredClone(raw), actions: structuredClone(pick[1].actions), channels: undefined, axes: undefined };
  const mainActions = pick[1].actions;
  const beforeMain = o.before ? (channels(o.before).find(([name]) => name === channel) ? o.before : null) : null;
  if (o.before && !beforeMain) throw new Error(`The before script has no ${channel} channel`);
  const start = o.startMs ?? 0;
  const end = o.endMs ?? durationMs(raw);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start) throw new Error('Invalid view interval');
  const plan = planRows(start, end, { width: o.width, detail: o.detail, rowSeconds: o.rowSeconds,
    rowsPerImage: o.rowsPerImage, maxPages: o.maxPages });
  const rendered = plan.rows.map((range, i) => renderRow(main, beforeMain, range, i, { ...o, actions: mainActions,
    graphBlock: o.graphBlock }));
  const pages = [];
  for (let i = 0; i < rendered.length; i += o.rowsPerImage) pages.push(rendered.slice(i, i + o.rowsPerImage));
  const caption = `${o.title ?? 'funscript'} · ${channel} · ${formatTime(start, 1)}–${formatTime(end, 1)} · ${Math.round(plan.pxPerSecond)} px/s · color = velocidad (u/s)`
    + (o.before ? ' · línea discontinua = versión anterior' : '') + (rendered.some(r => r.showDots) ? ' · círculos = acciones' : '');
  const images = pages.map((rowsInPage, pageIndex) => {
    let top = 0;
    const body = rowsInPage.map(row => {
      const nested = row.svg.replace(/\bid="([^"]+)"/g, (_, id) => `id="r${pageIndex}-${top}-${id}"`)
        .replace(/url\(#([^)]+)\)/g, (_, id) => `url(#r${pageIndex}-${top}-${id})`);
      const g = `<g transform="translate(0,${top})">${nested}</g>`;
      top += row.height + GAP;
      return g;
    }).join('\n');
    const height = Math.ceil(top + FOOTER);
    const pageText = pages.length > 1 ? ` · página ${pageIndex + 1}/${pages.length}` : '';
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${o.width}" height="${height}" viewBox="0 0 ${o.width} ${height}">`
      + `<rect width="100%" height="100%" fill="#fff"/>${body}${legend(o.width, top - GAP, caption + pageText)}</svg>`;
    return { svg, width: o.width, height, tokens: Math.ceil(o.width * height / 750) };
  });
  return { images, plan, stats: rendered.map(r => r.stats), channel, interval: { start_ms: start, end_ms: end } };
}

export function summaryLines(view) {
  const lines = [`detail=${view.plan.detail ?? 'custom'} row=${view.plan.rowMs / 1000}s px/s=${Math.round(view.plan.pxPerSecond)}`
    + `${view.plan.widened ? ' (rows widened to respect the page limit)' : ''}`,
  'row  time               acts  Vavg  V95  Vmax  pos'];
  for (const s of view.stats) {
    lines.push(`${String(s.index).padStart(3)}  ${formatTime(s.start_ms, 1)}–${formatTime(s.end_ms, 1)}`.padEnd(26)
      + `${String(s.actions).padStart(5)} ${String(s.vavg).padStart(5)} ${String(s.v95).padStart(4)} ${String(s.vmax).padStart(5)}  ${s.pos_min}–${s.pos_max}`);
  }
  return lines;
}

export async function main(argv = process.argv.slice(2)) {
  const { values: v } = parseArgs({ args: argv, options: Object.fromEntries([
    'input', 'before', 'output', 'start-ms', 'end-ms', 'from', 'to', 'channel', 'detail', 'row-seconds',
    'rows-per-image', 'max-pages', 'width', 'row-height'].map(name => [name, { type: 'string' }]).concat([['no-labels', { type: 'boolean' }]])) });
  if (!v.input || !v.output) throw new Error('Usage: funlib_view.mjs --input FILE --output NEW.png [--from 1:30 --to 2:10 | --start-ms N --end-ms N] [--detail overview|normal|fine] [--row-seconds N] [--before OLD.funscript] [--channel NAME] [--width 1300] [--row-height 118] [--rows-per-image 5] [--max-pages 2] [--no-labels]');
  if (v.detail && !PRESETS[v.detail]) throw new Error('detail must be overview, normal or fine');
  const ext = path.extname(v.output).toLowerCase();
  if (!['.png', '.svg'].includes(ext)) throw new Error('Output must be .png or .svg');
  const num = (name, fallback) => v[name] === undefined ? fallback : Number(v[name]);
  const raw = readJson(v.input);
  const view = buildView(raw, {
    before: v.before ? readJson(v.before) : undefined, title: path.basename(v.input), channel: v.channel,
    startMs: v['start-ms'] !== undefined ? Number(v['start-ms']) : v.from ? parseTime(v.from) : undefined,
    endMs: v['end-ms'] !== undefined ? Number(v['end-ms']) : v.to ? parseTime(v.to) : undefined,
    detail: v.detail, rowSeconds: num('row-seconds'), width: num('width', 1300), graphBlock: num('row-height', 118),
    rowsPerImage: num('rows-per-image', 5), maxPages: num('max-pages', 2), labels: !v['no-labels'] });
  const base = v.output.slice(0, -ext.length);
  const files = view.images.map((_, i) => view.images.length === 1 ? v.output : `${base}-p${i + 1}${ext}`);
  const taken = files.filter(file => fs.existsSync(file));
  if (taken.length) throw new Error(`Output exists: ${taken[0]}`);
  for (const [i, image] of view.images.entries()) {
    writeNew(files[i], ext === '.png' ? await sharp(Buffer.from(image.svg)).png({ compressionLevel: 9 }).toBuffer() : image.svg);
    console.log(`Saved ${files[i]} (${image.width}x${image.height}px, ~${image.tokens} image tokens)`);
  }
  console.log(summaryLines(view).join('\n'));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
