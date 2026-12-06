#!/usr/bin/env node
/** Offline observation and explicit edits using the installed, pinned funlib. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { register } from 'tsx/esm/api';
import sharp from 'sharp';
import { analyzeRange } from './analyze_funscript.mjs';

register(); // funlib 0.4.4 publishes TypeScript with extensionless imports.
const { Funscript, FunAction } = await import('@eroscripts/funlib');
const { toSvgElement } = await import('@eroscripts/funlib/rendering/svg');
const { clerpAt, smoothCurve, simplifyLinearCurve, handySmooth, limitPeakSpeed,
  actionsToZigzag, toStats } = await import('@eroscripts/funlib/utils/manipulations');

export const FUNLIB_VERSION = '0.4.4';
const sha = text => createHash('sha256').update(text).digest('hex');
const escape = value => String(value).replace(/[&<>"']/g, c => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[c]);

function finite(value, name, minimum = 0) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < minimum) {
    throw new Error(`${name} must be finite and >= ${minimum}`);
  }
  return value;
}

export function validateActions(actions, ceiling = Infinity) {
  if (!Array.isArray(actions) || !actions.length) throw new Error('Actions must be nonempty');
  let last;
  for (const a of actions) {
    if (!Number.isSafeInteger(a.at) || a.at < 0 || !Number.isFinite(a.pos) || a.pos < 0 || a.pos > 100) {
      throw new Error('Invalid action: timestamps must be integer ms and positions in 0..100');
    }
    if (last) {
      if (a.at <= last.at) throw new Error('Action timestamps must strictly increase');
      if (Math.abs(a.pos - last.pos) * 1000 / (a.at - last.at) > ceiling + 1e-9) {
        throw new Error(`Velocity exceeds ${ceiling} units/s at ${a.at}`);
      }
    }
    last = a;
  }
}

function channels(raw) {
  if (raw.axes && raw.channels) throw new Error('Ambiguous axes and channels; use one format');
  const others = raw.channels ? Object.entries(raw.channels) : (raw.axes ?? []).map(axis => [
    axis.channel ?? ({ L0: 'stroke', L1: 'surge', L2: 'sway', R0: 'twist', R1: 'roll', R2: 'pitch', A1: 'suck' }[axis.id]), axis,
  ]);
  const rows = [['stroke', raw], ...others];
  if (new Set(rows.map(([name]) => name)).size !== rows.length || rows.some(([name]) => !name)) {
    throw new Error('Duplicate or unknown axis');
  }
  for (const [, row] of rows) validateActions(row.actions);
  return rows;
}

function durationMs(raw) {
  const rows = channels(raw);
  const declared = raw.metadata?.duration;
  if (declared !== undefined) finite(declared, 'metadata.duration');
  return Math.max(declared ? Math.round(declared * 1000) : 0, ...rows.map(([, row]) => row.actions.at(-1).at));
}

function funActions(actions) {
  return actions.map(a => new FunAction(structuredClone(a)));
}

function clipActions(actions, start, end) {
  const fun = funActions(actions);
  return [{ at: 0, pos: clerpAt(fun, start) },
    ...actions.filter(a => a.at > start && a.at < end).map(a => ({ at: a.at - start, pos: a.pos })),
    { at: end - start, pos: clerpAt(fun, end) }];
}

function clippedScript(raw, start, end) {
  const script = new Funscript(structuredClone(raw));
  for (const row of script.allChannels) row.actions = funActions(clipActions(row.actions, start, end));
  // Avoid funlib's automatic duration heuristic and normalization when observing.
  script.metadata.duration = (end - start) / 1000;
  script.metadata.chapters = script.metadata.chapters.flatMap(chapter => {
    if (chapter.endAt <= start || chapter.startAt >= end) return [];
    chapter.startAt = Math.max(start, chapter.startAt) - start;
    chapter.endAt = Math.min(end, chapter.endAt) - start;
    return [chapter];
  });
  return script;
}

function namespaceSvg(svg, prefix) {
  const ids = [...svg.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
  for (const id of new Set(ids)) svg = svg.replaceAll(`id="${id}"`, `id="${prefix}-${id}"`)
    .replaceAll(`url(#${id})`, `url(#${prefix}-${id})`);
  return svg;
}

export function observe(raw, { before, title = 'Funscript', beforeTitle = 'Antes', startMs = 0,
  endMs, width = 1400, height = 160 } = {}) {
  const end = endMs ?? Math.max(durationMs(raw), before ? durationMs(before) : 0);
  for (const [name, value] of Object.entries({ startMs, endMs: end, width, height })) finite(value, name);
  if (!Number.isSafeInteger(startMs) || !Number.isSafeInteger(end) || end <= startMs) throw new Error('Invalid view interval');
  if (width < 500 || width > 10000 || height < 80 || height > 2000) throw new Error('Invalid SVG size');
  const sources = before ? [[beforeTitle, before], [title, raw]] : [[title, raw]];
  const report = { schema: 'funlib-observation/1', funlib_version: FUNLIB_VERSION,
    interval: { start_ms: startMs, end_ms: end }, units: 'normalized units/s (100-unit stroke)', sources: [] };
  const panels = sources.map(([label, source], i) => {
    const rows = channels(source);
    const view = clippedScript(source, startMs, end);
    const svg = namespaceSvg(toSvgElement(view, { width, height, normalize: false, mergeLimit: 0,
      durationMs: end - startMs, title: label, showChapters: true }), `panel${i}`);
    report.sources.push({ label, channels: rows.map(([channel, row]) => ({ channel,
      raw_actions: row.actions.length,
      metrics: analyzeRange(row.actions, startMs, end, 100, 5),
      // These use different definitions; keep the names and provenance separate.
      funlib_stats: toStats(funActions(clipActions(row.actions, startMs, end)), { durationSeconds: (end - startMs) / 1000 }),
    })) });
    return svg;
  });
  let y = 0;
  const nested = panels.map(svg => {
    const h = Number(svg.match(/\bheight="([\d.]+)"/)[1]);
    const positioned = svg.replace('<svg ', `<svg x="0" y="${y}" `);
    y += h + 16;
    return positioned;
  });
  const caption = `Intervalo ${startMs}–${end} ms · Posición 0–100 · Color: velocidad de comandos. Stats funlib ≠ Vavg/V95 del analizador.`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${y + 32}" viewBox="0 0 ${width} ${y + 32}"><rect width="100%" height="100%" fill="white"/>${nested.join('\n')}<text x="10" y="${y + 16}" font-family="Arial" font-size="12">${escape(caption)}</text></svg>`;
  const table = report.sources.flatMap(source => source.channels.map(row => {
    const m = row.metrics;
    return `<tr><td>${escape(source.label)}</td><td>${escape(row.channel)}</td><td>${row.raw_actions}</td><td>${Math.round(m.speed_mm_s.average)}</td><td>${Math.round(m.speed_mm_s.p95)}</td><td>${Math.round(m.speed_mm_s.max)}</td><td>${Math.round(m.position.min)}–${Math.round(m.position.max)}</td></tr>`;
  })).join('');
  const html = `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title>
<style>body{font:16px system-ui;margin:24px;background:#f4f5f7;color:#17202a}h1{font-size:24px}.graph{overflow:auto;background:white;border-radius:8px;padding:12px}table{border-collapse:collapse;background:white;margin-top:20px}td,th{padding:10px 16px;text-align:left;border-bottom:1px solid #ddd}p{max-width:1000px}button{padding:8px 14px;margin-bottom:12px}svg{max-width:none}</style>
<h1>${escape(title)}</h1><p>${escape(caption)} Los tiempos del gráfico son relativos al comienzo del intervalo. Los colores describen comandos; no miden sensaciones ni velocidad física calibrada.</p>
<button id="zoom" type="button">Ampliar ×2</button><div class="graph">${svg}</div>
<table><thead><tr><th>Fuente</th><th>Eje</th><th>Puntos originales</th><th>Vavg</th><th>V95</th><th>Vmax</th><th>Posición</th></tr></thead><tbody>${table}</tbody></table>
<p>Vavg y V95 provienen del analizador local, ponderadas por tiempo. En la cabecera de funlib, Actions cuenta extremos; AvgSpeed y MaxSpeed usan sus propias heurísticas.</p>
<script>const svg=document.querySelector('.graph>svg');document.querySelector('#zoom').onclick=()=>{const large=svg.getAttribute('width')==='${width}';svg.setAttribute('width',large?'${width * 2}':'${width}');document.querySelector('#zoom').textContent=large?'Tamaño original':'Ampliar ×2'};</script></html>`;
  return { svg, html, report };
}

export function manipulate(raw, plan) {
  const result = structuredClone(raw);
  channels(result);
  const ceiling = finite(plan.max_velocity ?? 500, 'max_velocity', Number.MIN_VALUE);
  const protectedMs = finite(plan.preserve_before_ms ?? 0, 'preserve_before_ms');
  if (!Array.isArray(plan.operations) || !plan.operations.length) throw new Error('Plan needs operations');
  const ledger = [];
  for (const step of plan.operations) {
    const channel = step.channel ?? 'stroke';
    const row = channels(result).find(([name]) => name === channel)?.[1];
    if (!row) throw new Error(`Missing channel ${channel}`);
    const start = step.start_ms ?? row.actions[0].at;
    const end = step.end_ms ?? row.actions.at(-1).at;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < protectedMs || end <= start) throw new Error('Invalid or protected edit interval');
    const left = row.actions.findIndex(a => a.at === start);
    const right = row.actions.findIndex(a => a.at === end);
    if (left < 0 || right < 0) throw new Error('Edit boundaries must be existing raw-action timestamps');
    const original = row.actions.slice(left, right + 1);
    let edited = funActions(original);
    const p = step.params ?? {};
    switch (step.op) {
      case 'smooth': {
        const radius = finite(p.radius_ms ?? 50, 'radius_ms', Number.MIN_VALUE);
        const passes = p.iterations ?? 1;
        if (!Number.isInteger(passes) || passes < 1 || passes > 100) throw new Error('iterations must be 1..100');
        edited = smoothCurve(edited, radius, passes, p.preserve_ends ?? true);
        break;
      }
      case 'simplify': edited = simplifyLinearCurve(edited, finite(p.threshold ?? 3, 'threshold')); break;
      case 'limit-speed': edited = limitPeakSpeed(edited, finite(p.max_speed ?? ceiling, 'max_speed', Number.MIN_VALUE)); break;
      case 'handy-smooth': edited = handySmooth(edited); break;
      case 'zigzag': edited = actionsToZigzag(edited); break;
      default: throw new Error(`Unknown manipulation: ${step.op}`);
    }
    const originals = new Map(original.map(a => [a.at, a]));
    edited = edited.map(a => ({ ...(originals.get(Math.round(a.at)) ?? {}), at: Math.round(a.at), pos: Math.round(a.pos) }));
    validateActions(edited, step.op === 'limit-speed' ? p.max_speed ?? ceiling : Infinity);
    if (edited[0].at < start || edited.at(-1).at > end) throw new Error('Manipulation escaped edit interval');
    row.actions.splice(left, original.length, ...edited);
    for (const [, axis] of channels(result)) validateActions(axis.actions, ceiling);
    ledger.push({ op: step.op, channel, start_ms: start, end_ms: end, params: p,
      before_count: original.length, after_count: edited.length });
  }
  return { result, report: { schema: 'funlib-manipulations/1', funlib_version: FUNLIB_VERSION,
    max_velocity: ceiling, operations: ledger } };
}

function readJson(file) { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); }

function writeNew(file, value) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, value, Buffer.isBuffer(value) ? { flag: 'wx' } : { encoding: 'utf8', flag: 'wx' });
}

export { channels, clippedScript, durationMs, funActions, clipActions, readJson, writeNew };

export async function main(argv = process.argv.slice(2)) {
  const command = argv[0];
  if (!['observe', 'manipulate'].includes(command)) throw new Error('Usage: funlib_tool.mjs observe|manipulate --input FILE --output NEW.png|NEW.svg|NEW.html|NEW.funscript [--report NEW.json]');
  const { values: v } = parseArgs({ args: argv.slice(1), options: Object.fromEntries(
    ['input', 'output', 'before', 'plan', 'report', 'start-ms', 'end-ms', 'width', 'height'].map(name => [name, { type: 'string' }])) });
  if (!v.input || !v.output || (command === 'manipulate' && (!v.plan || !v.report))) throw new Error('Missing input/output or manipulation plan/report');
  const inputs = [v.input, v.before, v.plan].filter(Boolean).map(f => path.resolve(f));
  const outputs = [v.output, v.report].filter(Boolean).map(f => path.resolve(f));
  const key = p => process.platform === 'win32' ? p.toLowerCase() : p;
  if (new Set(outputs.map(key)).size !== outputs.length || outputs.some(p => inputs.map(key).includes(key(p)) || fs.existsSync(p))) throw new Error('Outputs must be new and distinct from inputs');
  const raw = readJson(v.input);
  let report, output;
  if (command === 'observe') {
    const ext = path.extname(v.output).toLowerCase();
    if (!['.png', '.svg', '.html'].includes(ext)) throw new Error('Observation output must be .png, .svg or .html');
    const observation = observe(raw, { before: v.before ? readJson(v.before) : undefined,
      title: path.basename(v.input), beforeTitle: v.before ? path.basename(v.before) : undefined,
      startMs: v['start-ms'] === undefined ? 0 : Number(v['start-ms']),
      endMs: v['end-ms'] === undefined ? undefined : Number(v['end-ms']),
      width: v.width === undefined ? 1400 : Number(v.width), height: v.height === undefined ? 160 : Number(v.height) });
    output = ext === '.png'
      ? await sharp(Buffer.from(observation.svg)).png().toBuffer()
      : observation[ext === '.svg' ? 'svg' : 'html'];
    report = observation.report;
  } else {
    if (v.before || v['start-ms'] || v['end-ms']) throw new Error('Specify edit intervals in the plan');
    const edited = manipulate(raw, readJson(v.plan));
    output = JSON.stringify(edited.result);
    report = edited.report;
  }
  report.input_sha256 = sha(fs.readFileSync(v.input));
  if (v.before) report.before_sha256 = sha(fs.readFileSync(v.before));
  report.output_sha256 = sha(output);
  writeNew(v.output, output);
  if (v.report) writeNew(v.report, JSON.stringify(report, null, 2));
  console.log(`Saved ${v.output} (funlib ${FUNLIB_VERSION})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
