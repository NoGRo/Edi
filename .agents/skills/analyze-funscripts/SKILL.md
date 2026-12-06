---
name: analyze-funscripts
description: Analyze, visually inspect with funlib SVG, compare, chapter, and catalog Handy/OSR `.funscript` files, optionally paired with local videos and transcripts. Use for motion metrics, progression or interval diagnosis, reusable video sections, EDI `Definitions.csv`, exact raw-action boundaries, or compact local Whisper transcription. Supports general funscript/media libraries rather than a specific session type.
---

# Analyze Funscripts

Use the bundled scripts instead of loading action arrays into context. Treat motion and transcript measurements as evidence, not physiological truth.

For music-based creation, selective motion edits, section-wide pawn patterns, OFS chapter export, and revision delivery, use the companion [create-funscripts](../create-funscripts/SKILL.md). Keep this skill focused on measurement, chaptering, and catalogs.

## Analyze

Run a compact pass first:

```powershell
node scripts/analyze_funscript.mjs <file-or-directory> --format compact
```

Compact CLI output uses schema `FS2`: write duty as `D95%` and mechanical load as `CM0`–`CM5`. Keep `D` measured and `CM` derived; neither describes a bodily response.

Use `--timeline --window 10` only for progression. Use JSON for downstream code. Use `--raw --format json --output FILE` only when an explicit point-by-point artifact is required; never load the complete raw array into model context.

Resolve EDI definitions and relative playback positions with:

```powershell
node scripts/analyze_funscript.mjs --definitions Definitions.csv --entry NAME --at 42 --span 10
node scripts/analyze_funscript.mjs --definitions Definitions.csv --entry NAME --seek-ms 318000 --span 10
```

Assume `100 mm` physical travel unless known; pass `--stroke-mm` when calibrated.

Generate a reusable compact Markdown catalog for every EDI definition with:

```powershell
node scripts/generate_definitions_catalog.mjs Definitions.csv --output DEFINITIONS-ANALYSIS.md
```

Add category metadata when available:

```powershell
node scripts/generate_definitions_catalog.mjs Definitions.csv --catalog Galleries.csv --category-name-column Nombre --category-column Categoria --category-order RestNoMotion,edgeResist,edgeChallenge,Mhbhj,PornstarPMV --output DEFINITIONS-ANALYSIS.md
```

This tool accepts numeric millisecond times and readable `HH:MM:SS.mmm`, preserves definition duration, analyzes only the available action timeline, and reports any remaining audiovisual tail separately.
## Observe and compare

Use **`@eroscripts/funlib` Visualization** as the default visual tool for script observation, pattern analysis and before/after review, including scripts edited with My Tools local. Prefer PNG for direct inspection with `view_image`; use HTML for an interactive artifact and SVG only when the vector itself is needed. Pair a full overview with detailed interval views for the passages under discussion. Keep the compact analyzer as independent numerical evidence.

```powershell
if (-not (Test-Path node_modules)) { npm ci --ignore-scripts --no-audit --no-fund }
node scripts/funlib_tool.mjs observe --input Video.funscript --output Video.observacion.png
node scripts/funlib_tool.mjs observe --input Video.rev3.funscript --before Video.rev2.funscript --start-ms 30000 --end-ms 62000 --output comparacion.png
```

### Vista rica por rangos (`view`): la forma por defecto de mirar un funscript

Para inspeccionar un funscript entero o un tramo concreto usar **`funlib_view.mjs`**, que reutiliza el renderer SVG de funlib (barra de capítulos, cabecera con estadísticas y mapa de calor por velocidad, línea coloreada) y añade lo que `observe` no da: regla de tiempo absoluto, rejilla de posición 0–100, límites de capítulo, círculos en cada acción y valor numérico de picos y valles, y la versión anterior como línea discontinua con `--before`. Parte el rango en filas y las agrupa en pocas imágenes de tamaño fijo, de modo que el coste en tokens esté acotado (≈800–1700 tokens por imagen, impresos al guardar). También imprime una tabla de texto por fila (acciones, Vavg, V95, Vmax, rango de posición).

```powershell
# Entero: elige solo el detalle más fino que cabe en 2 imágenes
node scripts/funlib_view.mjs --input Video.funscript --output vista.png
# Un tramo (mm:ss, segundos con "s" o ms con "ms") con máximo detalle
node scripts/funlib_view.mjs --input Video.funscript --from 1:00 --to 1:30 --detail fine --output tramo.png
# Antes/después sobre un tramo
node scripts/funlib_view.mjs --input v2.funscript --before v1.funscript --from 2:10 --to 2:40 --output cambio.png
```

Detalle: `overview` ≈10 px/s, `normal` ≈40, `fine` ≈120 (sin `--detail` se elige automáticamente). Límites de coste: `--rows-per-image` (5), `--max-pages` (2; un rango que no cabe ensancha las filas en vez de crear más imágenes) y `--width` (≤1500). Con rangos largos mirar primero la vista global y luego pedir tramos cortos con `--from/--to` donde haga falta ver acciones individuales (los círculos aparecen cuando hay ≥5 px por acción). `--channel` elige otro canal y `--no-labels` oculta los números de picos. Los destinos deben ser nuevos; si hay varias páginas se guardan como `-p1`, `-p2`. Usar `observe` solo cuando se necesite HTML interactivo o el reporte JSON.

Read [funlib.md](references/funlib.md) for installation, interval and multi-axis views, statistics differences, and optional Manipulations. Observation does not modify scripts. Its original header statistics differ from local Vavg/V95: use the separately labeled metrics in the HTML table/report to draw numerical conclusions. Use actual funlib manipulations only for requested edits, followed by before/after observation and validation; smoothing or simplification can remove deliberate microrebounds.

## Transcribe paired media

Always invoke the installed `whisper` console command directly from `PATH`. Do not call Whisper through Python, `python -m whisper`, or an improvised wrapper. Do not install or repair Whisper, PyTorch, CUDA, NumPy, or models without explicit authorization.

First verify the active console resolves the command:

```powershell
Get-Command whisper -ErrorAction Stop
```

Generate a complete SRT beside the media with the console command:

```powershell
whisper <media> --model medium --language en --device cuda --output_format srt --output_dir <media-directory>
```

Use the device explicitly requested or known to work for the user. Never fall back silently from CUDA to CPU. If `whisper` is missing or fails because the active shell has the wrong environment, stop transcription and give the user the exact `whisper` command to run in their working CUDA console. Do not substitute a Python helper.

If usable `.srt` files already exist, use them directly instead of retranscribing. The sectioner prefers matching `.transcript.tsv`, then `.srt`.

## Create reusable chapters and definitions

Run the generic sectioner on a funscript or a directory:

```powershell
node scripts/section_funscript_media.mjs <file-or-directory> --transcripts auto
```

It:

- analyzes all actions in memory and snaps boundaries to exact action timestamps;
- optionally uses matching transcript timing as secondary evidence;
- writes chapters into the source `.funscript`;
- writes or merges `Definitions.csv` in the source directory;
- creates `name.bak.funscript` only when the source already had chapters;
- creates no backup when adding chapters to a chapterless source;
- creates no `raw/`, `augmented/`, cache, report, or other process directory.

Treat exact section boundaries as a primary result. Choose the semantic transition first, then snap both start and end to real raw-action timestamps; never leave a boundary at the center or edge of an arbitrary analysis window. Preserve the exact integer millisecond values in chapters and `Definitions.csv`. Adjacent reusable sections must meet cleanly without unintended gaps or overlaps.

Use `--dry-run` before unfamiliar libraries. Use `--definitions-mode replace` only when replacing the entire definition catalog is intended; the default `merge` preserves rows for out-of-scope scripts.

In EDI `Definitions.csv`, write `FileName` as the discovered asset base name, never with the `.funscript` extension. Example: `RavenRitual.funscript` must use `RavenRitual`. Avoid unintended dots in the base name because EDI can interpret the final dotted suffix as a variant; when necessary, create a simple alias and reference that alias without its extension.

The generic motion roles are `intro`, `still`, `low motion`, `steady`, `build`, `high motion`, and `cooldown`. Do not infer anatomy, edging, climax, music synchronization, or user response unless transcript/user evidence supports that interpretation.

## Write human catalogs

Default to a compact, section-based catalog like `GOON-INFINITE-ANALYSIS.md`, rather than a verbose report or one large comparison table. Define the notation and shared caveats once in a short reading guide, then use terse expressions in each entry without repeating what the fields mean.

For PMV libraries, use this default entry shape when the evidence exists:

```markdown
### Alias — source title

- Base: duration, Vavg/V95 | P05-95 | duty | mechanical load; pattern.
- Arc: three compact movement/position expressions.
- Peaks: crest count; relative-high share / longest plateau.
- Tags: concise, deduplicated tags.
- Peaks and plateaus: selected time spans with compact V/P/pattern expressions.
```

Use compact symbols such as `V410/833`, `P1-92`, `D95%`, and `CM5` only after defining them once. Display measured results as whole numbers: round velocities, positions, percentages, rates, complexity, counts, and comparable metrics to integers while retaining full precision in calculations and JSON. Timestamps are not metric decimals: preserve millisecond precision when it is needed to identify an exact raw-action boundary. Merge overlapping or equivalent intervals, deduplicate tags and phrases, and omit unavailable or non-discriminating fields instead of filling the catalog with placeholders. Keep warnings only where they change interpretation; consolidate shared warnings in the reading guide.

For every catalog section or selected interval, derive its start and end from exact raw-action timestamps. Use analysis windows only to find candidate transitions, never as the final cut points. Prefer compact `MM:SS` or `HH:MM:SS` display when it remains unambiguous; include `.mmm` only when whole-second display would hide a materially different boundary. Store or emit the authoritative boundary as integer milliseconds wherever the artifact supports it.

For non-PMV libraries, preserve the same compact grammar but derive sections from the material's actual selection dimensions. Do not force PMV tags, three-part arcs, peaks, plateaus, or gallery groupings onto content where they are not useful. Choose the smallest repeated entry schema that supports comparison and selection, and state any collection-wide vocabulary only once.

Prefer one authoritative catalog artifact. Do not duplicate the same per-item facts in a detailed report, a summary table, and a second catalog unless the user explicitly requests separate artifacts. Metrics describe commands; audiovisual or narrative labels require title, transcript, metadata, or user evidence.

## Interpret

- `P05-95`: robust occupied band on the normalized `0..100` device axis.
- `Vavg/mov/p95/max`: whole-time average, moving-time average, time-weighted p95, and instantaneous segment maximum in mm/s.
- `Dn%`: duty, the measured share of time above the movement threshold; example `D95%`.
- `CM0`–`CM5`: derived mechanical-load band from whole-scope Vavg, with `CM0` reserved for near-still low-duty commands. Use `CM0` rest/near-still, `CM1` very low, `CM2` moderate, `CM3` medium, `CM4` high, and `CM5` very high. It is not sensation or physiology.
- `cx` and `pattern`: heuristic geometry/complexity, not sensation.
- Prefer `Vavg`, `Vmov`, and `V95`; treat `Vmax` as a spike indicator.
- Honor metadata mismatches, invalid actions, clipping, and missing-motion warnings.
- Use user reactions as primary truth.

Read [compact-format.md](references/compact-format.md) when field definitions, JSON shape, or human catalog formatting are needed.
