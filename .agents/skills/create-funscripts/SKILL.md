---
name: create-funscripts
description: Crear y revisar archivos .funscript desde música o scripts existentes, con capítulos compatibles con OFS, patrones por sección, progresión y versiones verificadas. Usar para autoría y edición offline; para catalogar bibliotecas sin editar, usar analyze-funscripts.
---

# Crear funscripts

Crear un resultado reproducible y revisable desde el primer borrador. Conservar originales, tiempos musicales, capítulos y preferencias expresas. Esta skill produce archivos offline; no controla un dispositivo.

## Contexto antes de editar

Inspeccionar archivos reales, revisiones y herramientas instaladas. Distinguir un resultado terminado de un MP4 parcial. Reutilizar orden, autorizaciones y límites ya acordados; preguntar únicamente por información que realmente falte.

Leer [preferencias confirmadas](references/preferences.md) para trabajos de este usuario. Son preferencias contextuales, no requisitos universales: el pedido actual prevalece. Para formato, audio y concatenación, leer [flujo y compatibilidad](references/workflow.md). Para ondas, pawn y progresión, leer [autoría musical](references/authoring.md).

## Crear o modificar

- Usar FunscriptForge/videoflow instalado para el análisis musical y borrador cuando esté disponible. El CLI oficial sirve aunque la GUI no esté instalada. Registrar versión/commit; no afirmar que se instaló una aplicación por haber descargado su instalador.
- Construir un plan por capítulo **original completo**. Cada capítulo después del calentamiento puede tener pasajes fuertes y variaciones; no asignar descanso a un video entero por su nombre.
- Elegir frases por el mapa musical y acciones reales. Los tiempos autoritativos son enteros en milisegundos. Beat tracking ofrece candidatos, no una garantía de sincronización perceptiva.
- Variar amplitud, zona, densidad y forma por pasaje; evitar centrar todo en 50 o sostener el máximo en paredes largas. Un límite de 500 es un techo de comandos, no un objetivo permanente ni una velocidad física sin calibración.
- **Pawn es un patrón de sección:** cada ciclo completo tiene rebote inferior; la variante más intensa añade uno superior. Alternar rebote más lento o a igual velocidad dentro de secciones elegidas. No reemplazarlo por un único acento o dos rebotes en el mismo extremo.
- Aplicar reducciones selectivas sobre extremos altos/bajos. Si existe un piso lento aprobado, medirlo por pasaje y conservarlo salvo cambio explícito. Una rampa de intensidad debe comprobarse sobre la trayectoria resultante, no solo sobre la curva de ganancia.

`scripts/funscript_tool.py` contiene operaciones portables de capítulos, auditoría, generación de borradores, edición por plan y publicación con respaldo. Leer [herramientas y planes](references/tools.md) para los comandos y esquemas. `scripts/media_tool.py` concatena por manifiesto con `-c copy`, verifica decodificación y extrae audio respetando timestamps.

Para edición directa sin Lua/OFS, usar `scripts/local_mytools.py`: ondas, escalado por función, normalización, rampas, offsets, inversión, alternancia, pendientes, espejo, copia/repetición, inserción, limpieza y recorte por selección. Leer [My Tools local](references/local-mytools.md) para contratos, planes, comparación con el original y opciones no implementadas. Usar `--beats` cuando los períodos estén expresados en beats; sin mapa se usan segundos.

Para usar **Function / Scale by Function reales de My Tools** o comparar paridad, utilizar `scripts/mytools_adapter.py` con una ruta explícita al Lua del autor. Conservar coordenadas musicales fuera de Lua, usar fase de beats para la forma y restaurar milisegundos al exportar. No distribuir aquí el plugin de terceros ni presentar los patrones propios como funciones incorporadas en OFS.

Los [códigos de la sesión](references/session-code.md) están respaldados como recetas históricas. Contienen parámetros y rutas particulares; no ejecutar sus publicadores para una tarea nueva. Usar las herramientas portables o adaptar solo el componente pertinente.

## Revisar y entregar

Antes de publicar, comprobar todos los puntos: `at` entero y creciente, `pos` entero entre 0 y 100, velocidad máxima, duración y límites de capítulos. Comparar capítulos e intro protegida contra la base. Auditar cada ciclo pawn, sus rebotes y coincidencia con el mapa de beats. Los puntos de interpolación cercanos no son ciclos adicionales.

Medir medias por cuarto/frase, V95 ponderada por tiempo, tiempo en cada zona, recorridos amplios y tramos uniformes. Para observar scripts y comparar versiones, usar por defecto **Visualization de `@eroscripts/funlib`** mediante `../analyze-funscripts/scripts/funlib_view.mjs` (vista rica por rangos: regla de tiempo, rejilla, capítulos, acciones, valores de extremos y `--before` para comparar, con coste de imagen acotado; ver la sección "Vista rica por rangos" de analyze-funscripts). Usar `funlib_tool.mjs observe` solo para HTML interactivo o reporte JSON. Revisar una vista global y detalles `--from/--to` de las secciones cambiadas y transiciones. Leer [integración funlib](../analyze-funscripts/references/funlib.md) para comandos y Manipulations opcionales. Mantener `plot_review.py` para gráficos específicos de progresión de medias. Usar el analizador independiente de `analyze-funscripts` y assessment de Forge si están disponibles; estos complementan la revisión musical, no la sustituyen.

Publicar primero una versión `Nombre.revN.funscript`; respaldar la copia anterior con su propio número y actualizar atómicamente `Nombre.funscript` después de validar. No usar `Nombre - Revision N.funscript`: este usuario necesita el sufijo `.revN` para OFS. Verificar hashes de copia activa y versión. Nunca sobreescribir una revisión distinta ya existente.

Entregar el archivo, un informe breve con medidas y ejemplos revisados, y cualquier limitación real de sincronización o herramientas. Subir a Git solamente los archivos autorizados; excluir videos, audio, entornos, credenciales y cambios ajenos.
