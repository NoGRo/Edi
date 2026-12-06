# Observar y editar con funlib

La preferencia del usuario es usar **SVG Visualization de `@eroscripts/funlib`** para observar scripts, revisar patrones y comparar resultados. El motor está instalado en esta skill con versión fijada **0.4.4** y lockfile. Sus importaciones TypeScript se resuelven con `tsx` desde el wrapper; los comandos se ejecutan con Node, sin flags adicionales. Requiere Node >=22.13.

## Observación

Desde la raíz del proyecto:

```powershell
node .agents/skills/analyze-funscripts/scripts/funlib_tool.mjs observe --input Video.funscript --output Video.observacion.png
```

PNG es la salida predeterminada para inspección visual directa con `view_image`; se rasteriza localmente desde el SVG de funlib y no necesita navegador ni red. Usar `.html` cuando el usuario necesite ampliación ×2 y la tabla de métricas, o `.svg` para conservar el vector. Los destinos deben ser nuevos; no se sobrescriben archivos. El archivo original no cambia.

Comparar versiones sobre la misma escala de tiempo y observar una sección:

```powershell
node .agents/skills/analyze-funscripts/scripts/funlib_tool.mjs observe --input Video.rev3.funscript --before Video.rev2.funscript --start-ms 30000 --end-ms 62000 --output comparacion.png --report comparacion.json
```

`--start-ms` / `--end-ms` son límites enteros exactos. Los gráficos de intervalo usan tiempo relativo a su comienzo; el título inferior y el reporte registran los límites absolutos. Se interpola la posición en los bordes solo para dibujar; esto no crea acciones en el original ni define capítulos nuevos. Fuera del recorrido de acciones se sostiene el primer/último valor para representar pausas y comparar scripts de distinta longitud. El intervalo completo usa la mayor duración entre metadatos y acciones de todas las fuentes. `--width` (1400 por defecto) y `--height` (160 por eje) permiten más detalle.

Soporta acciones principales y canales `channels` (v2) o `axes` con IDs TCode (v1.1). Las acciones deben estar ordenadas, con tiempos enteros crecientes y posiciones finitas 0..100; un dato inválido se rechaza sin repararlo silenciosamente. La visualización desactiva `normalize` y la fusión de velocidades (`mergeLimit: 0`) para conservar la trayectoria y los colores por segmento. No usar una vista global comprimida para evaluar rebotes: renderizar además el intervalo pertinente.

### Cómo leer las cifras

La cabecera original de funlib conserva sus nombres: **Actions cuenta extremos**, `AvgSpeed` usa una heurística sobre zigzags rápidos y `MaxSpeed` estima velocidad requerida entre extremos. No son el conteo raw, Vavg ni el máximo instantáneo del analizador local.

La tabla HTML y `report.sources[].channels[].metrics` contienen las métricas locales independientes: promedio sobre todo el intervalo, V95 ponderada por duración y máximo entre acciones. Aquí se usa recorrido normalizado de 100 unidades: una equivalencia física en mm/s requiere calibración y `--stroke-mm` en el analizador principal. El reporte separa `funlib_stats` y `metrics`. No interpretar colores como respuesta fisiológica ni corregir un script solo para cambiar su color.

## Vista rica por rangos

`scripts/funlib_view.mjs` (`npm run view -- ...`) compone filas con `toSvgG` de funlib y superpone regla de tiempo absoluto, rejilla 0/25/50/75/100, límites de capítulo, acciones y valores de extremos; `--before` dibuja la versión anterior discontinua. Presupuesto: imágenes ≤1500 px por lado, ≤5 filas por imagen y ≤2 imágenes por defecto. Cada fila es un tramo `row-seconds`; los números de la tabla impresa usan el mismo analizador local que `observe` (Vavg/V95 ponderadas por tiempo, unidades normalizadas/s), mientras la cabecera de cada fila conserva las cifras heurísticas de funlib. Las pruebas están en `scripts/test_funlib_view.mjs`.

## Manipulations útiles

Las ediciones son explícitas, sobre una copia nueva, conservando el JSON original y todos sus metadatos. No se usa `Funscript.toJSON()` para publicar porque puede ajustar formatos/campos. El análisis por sí solo no activa manipulaciones.

| `op` | Función real de funlib | Parámetros |
| --- | --- | --- |
| `smooth` | `smoothCurve` | `radius_ms` (50), `iterations` (1), `preserve_ends` (true) |
| `simplify` | `simplifyLinearCurve` | `threshold` (3 unidades de posición) |
| `limit-speed` | `limitPeakSpeed` | `max_speed` (por defecto el techo del plan) |
| `handy-smooth` | `handySmooth` | Preset del autor: usa internamente 550 y 60 ms; puede mover tiempos y quitar puntos |
| `zigzag` | `actionsToZigzag` | Conserva extremos; elimina geometría intermedia |

Plan mínimo:

```json
{
  "max_velocity": 500,
  "preserve_before_ms": 30000,
  "operations": [
    {"op":"simplify","channel":"stroke","start_ms":30000,"end_ms":62000,"params":{"threshold":1}},
    {"op":"smooth","channel":"stroke","start_ms":70000,"end_ms":90000,"params":{"radius_ms":80,"iterations":1}}
  ]
}
```

Los intervalos de ejemplo deben sustituirse por timestamps reales del script. Las dos fronteras de cada edición deben ser acciones existentes; una frontera interpolada de la vista no es una frontera de edición. El canal predeterminado es `stroke`; se pueden editar canales secundarios por nombre. Si se omiten los límites, se usa todo el canal. Las operaciones se aplican en orden sobre el resultado anterior.

```powershell
node .agents/skills/analyze-funscripts/scripts/funlib_tool.mjs manipulate --input Video.funscript --plan cambios.json --output Video.borrador.funscript --report cambios.funlib.json
```

Se redondean tiempos y posiciones a enteros y se validan posiciones, orden y techo de **todos los ejes y transiciones tras cada operación**. Para limit-speed se comprueba además el límite solicitado sobre los puntos exportados. Un resultado que no cumpla se rechaza, sin inventar garantías del algoritmo de terceros ni publicar el archivo. HandySmooth no equivale a una calibración física y su preset puede incumplir un techo menor del usuario: también debe pasar la validación. No aplicar smooth, simplify o zigzag sobre pawn u otros microrebotes sin revisar una comparación antes/después: pueden eliminarlos.

Se conservan acciones fuera de la selección, intro protegida y metadatos. Los nuevos tiempos de HandySmooth deben quedar dentro de la selección. El reporte contiene el ledger, versión y hashes SHA-256; no contiene todas las acciones. Después de cualquier edición, observar con `--before`, medir con el analizador y publicar revisiones mediante `create-funscripts/scripts/funscript_tool.py publish`.

## Instalación y comprobación

Las dependencias están fijadas en `package-lock.json`. Si `node_modules` no existe después de actualizar o copiar la skill, materializarlo una sola vez antes de observar:

```powershell
npm --prefix .agents/skills/analyze-funscripts ci --ignore-scripts --no-audit --no-fund
node --test .agents/skills/analyze-funscripts/scripts/test_*.mjs
```

La salida PNG usa `sharp` fijado en el mismo lockfile. Si el Node de `C:/Program Files/nodejs` no puede consultar npm por EACCES, ejecutar el CLI de npm con el Node del runtime de Codex; no cambiar ajustes globales. `node_modules` está ignorado, por lo que una copia limpia necesita `npm ci` aunque la skill ya esté instalada.

Fuentes del autor: [repositorio y API](https://github.com/Eroscripts/funlib), [SVG](https://github.com/Eroscripts/funlib/blob/main/src/rendering/svg.ts), [Manipulations](https://github.com/Eroscripts/funlib/blob/main/src/utils/manipulations.ts). Las notas de esta integración se refieren al paquete npm 0.4.4 instalado, que puede diferir de `main`.
