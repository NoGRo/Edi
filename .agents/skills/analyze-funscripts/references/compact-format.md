# Compact format and metric reference

## Human catalog artifacts

Human-facing catalogs use a different compact form from the CLI lines below. Their default is a short reading guide followed by sectioned item cards whose labels and expressions remain consistent across the collection.

All displayed measurement results use integers. Round only for presentation; retain full calculation precision in JSON or intermediate analysis. Percentages, velocities, position bands, rates, complexity scores, and similar results do not show decimal places.

Section and interval boundaries are exact raw-action timestamps, not rounded analysis-window edges. Chapters and EDI definitions retain integer milliseconds. Human-readable times may omit milliseconds when that does not obscure the cut, but use `.mmm` when required to distinguish the exact action point.

For PMVs, prefer:

```markdown
## Reading guide

- `Vx/y`: whole-scope Vavg / time-weighted V95 in mm/s.
- `Pa-b`: robust P05-P95 position band on the 0-100 axis.
- `Dn%`: duty, or measured share of time above the movement threshold.
- `CMn`: derived mechanical-load band, from `CM0` near-still through `CM5` very high.

## PMV detail

### Alias — source title

- Base: 00:04:03, V410/833 | P1-92 | D95% | CM5; textured.
- Arc: V362 P5-93 / V448 P0-92 / V420 P0-84.
- Peaks: 5 (5 major); Q4 / longest plateau: 54% / 00:00:30.
- Tags: tag-a, tag-b, tag-c.
- Peaks and plateaus: 03:02-03:06: V1391/1500 | P10-71; regular; ...
```

This is a semantic template, not a mandatory list of headings. Non-PMV catalogs should retain its compactness, exact action-aligned boundaries, integer results, one-time glossary, stable expressions, deduplication, and per-item comparability while choosing headings suited to that library. Omit fields that are unsupported or do not help distinguish entries. Do not restate field definitions, shared caveats, tags, equivalent intervals, or identical conclusions in every item.

## Lines

```text
D|entry=SlowStart|file=fast.funscript|abs=00:04:36-00:06:44|source=chapter
FS2|file=fast.funscript|scope=SlowStart+00:00:37-00:00:47|dur=00:00:10|...|D95%|CM4|warn=0
C|00:04:36-00:06:44|SlowStart|P05-95=5-100|...|pattern=mixed
T|00:04:40-00:05:10|P05-95=0-100|...|pattern=regular
W|metadata duration differs from action timeline by 5596.3s
```

- `D`: resolved EDI definition or embedded chapter.
- `FS2`: whole selected scope; `FS2` is the compact schema version using `Dn%` and `CMn` tokens.
- `C`: embedded chapter summary.
- `T`: sampled windows merged when categorical motion signatures match.
- `W`: data-quality warning.

## Fields

- `dur`: analyzed duration, including a first-position hold from time zero when applicable.
- `n`: normalized source action count after duplicate timestamp handling.
- `stroke`: assumed travel used to convert position delta to millimeters.
- `P05-95`: time-sampled 5th-to-95th percentile position band.
- `Pmin-max`: absolute extrema.
- `zone`: `lower`, `lower-mid`, `middle`, `upper-mid`, `upper`, or `broad`.
- `Vavg/mov/p95/max`: path/full time, path/moving time, time-weighted p95 segment speed, and maximum segment speed, in mm/s.
- `Dn%`: percentage of time at or above `--move-threshold` (default `5 mm/s`), for example `D95%`.
- `CMn`: derived mechanical load. `CM0` requires duty below 5% and Vavg below 5 mm/s; otherwise `CM1` is Vavg below 75, `CM2` below 150, `CM3` below 250, `CM4` below 350, and `CM5` is 350 or more. The band summarizes commands, not sensation.
- `cx`: `0..100` heuristic from reversal density, stroke diversity, timing irregularity, and mixed-scale strokes.
- `pattern`: `still`, `simple`, `regular`, `mixed`, `textured`, or `vibration`.
- `P@` and `V@`: interpolated position and commanded segment speed at an exact `--at` point.

Position is a device axis, not anatomy. `0` and `100` only become base/tip after orientation is known.

## Calculation

For actions `(t0,p0)` and `(t1,p1)`:

```text
speed_mm_s = abs(p1-p0) / 100 * stroke_mm / ((t1-t0)/1000)
```

Average speed is physical path divided by elapsed time. Speed percentiles are weighted by segment duration so dense authoring does not dominate. Position percentiles use uniform time samples. Zero-distance actions do not create reversals.

The pattern label describes command geometry, not sensation or musical synchronization. For exact thresholds, inspect the script only when modifying the analyzer.

## EDI Definitions

The reader accepts case-insensitive CSV headers `Name`, `FileName`, `StartTime`, `EndTime`, `Type`, and `Loop`. Definition times may be numeric milliseconds or readable `HH:MM:SS.mmm`. A filename without an extension resolves beside the CSV with `.funscript` appended.

If `--entry` is not a CSV row, the resolver searches chapter names in the funscripts referenced by the CSV. CLI `--at`, `--seek-ms`, `--from`, and `--to` are relative to the resolved entry; `--seek-ms` accepts the millisecond unit used by the EDI API. Output retains absolute file offsets for playback decisions.

## JSON shape

```json
{
  "schema": "funscript-analysis/1",
  "file": "...",
  "selection": {},
  "assumptions": {"stroke_mm": 100.0, "move_threshold_mm_s": 5.0},
  "summary": {"movement_duty": 0.95, "mechanical_load": {"code": "CM4", "level": 4, "label": "high mechanical load"}},
  "chapters": [],
  "timeline": [],
  "warnings": []
}
```

`timeline` is empty unless `--timeline` is supplied. Use JSON for code; use compact output for model context.
