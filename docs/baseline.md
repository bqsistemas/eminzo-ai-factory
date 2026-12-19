# Línea base de la fábrica

Antes de construir Clarify, CodeGraph y Engram hace falta un punto de comparación:
cuánto cuesta hoy entregar un PR y cuánto trabajo hace cada agente. Esta página
explica qué mide `job metrics baseline`, qué deja fuera a propósito y cómo
capturarlo.

## Cómo medir una línea base hoy

Clarify viene encendido por defecto y, si instalaste CodeGraph y Engram con
`eminzo install`, también están encendidos. Para medir la línea base apágalos
en esta máquina antes de lanzar los jobs, y vuelve a encenderlos al terminar:

```
eminzo capabilities off clarify codegraph engram
eminzo capabilities            # comprueba que los tres están en off
eminzo capabilities on clarify codegraph engram
```

Para apagarlos solo en un repositorio usa `--repo`.

## Qué mide

`factory/bin/job metrics baseline [--json]` es una lectura (no escribe nada, no
usa GitHub) sobre los jobs **terminados** (`merged` o `rejected`) de esta máquina:

- **Costo por PR mergeado**: costo total (USD) de los jobs terminados con costo
  conocido, dividido por los jobs `merged` **con costo conocido**. Incluye el costo
  de los rechazados: es lo que costó llegar a esos PR. Los `merged` sin costo
  conocido se informan aparte (`merged_unknown_cost`) y no entran en el divisor;
  sin ningún `merged` con costo conocido el valor es `null`. Además, la mediana
  de costo por job.
- **Rondas por job** (mediana) y **first-pass yield** (`GATE: PASS` en la ronda 1):
  son las mismas definiciones de `job metrics`.
- **Por rol**: la mediana por job de tokens de entrada, salida, lectura y
  escritura de caché, y llamadas a herramientas, a partir de `usage_by_agent`
  (ver [codex-costs.md](codex-costs.md)).
- **Sin uso**: los jobs terminados sin `usage_by_agent` se cuentan aparte
  ("without usage") y nunca entran como 0. Un campo que ningún job reporta (por
  ejemplo `tool_calls` en Codex) sale `n/a` (`null` en `--json`).
- Los jobs con un `job.json` ilegible se cuentan y se omiten.

## Qué no mide: la sesión orquestadora

Se mantiene la decisión de [codex-costs.md](codex-costs.md): la sesión que corre
`/eminzo-factory` maneja varios jobs y lo que la persona haga ahí, así que **no se
reparte entre jobs**. El informe la muestra aparte:

- **Claude**: sesiones y USD de `orchestratorCost` (la misma cifra que
  `job summary --orchestrator`). Es una cota superior y es de toda la máquina, no
  solo de los jobs listados.
- **Codex**: `not reported`.

`usage_by_agent` es local y no viaja en `job.snapshot`.

## Cómo capturarla

```bash
factory/bin/job metrics baseline                 # texto
factory/bin/job metrics baseline --json > baseline-AAAA-MM-DD.json
```

Para que un job tenga uso hay que correr `job <id> sync` mientras sus transcripts
(Claude) o rollouts (Codex) existan; los jobs anteriores a `usage_by_agent` no lo
tienen y salen como "without usage". Repetí la captura con el mismo comando
después de cada cambio que se quiera comparar.

## Línea base 2026-12-18

Salida de `factory/bin/job metrics baseline` en este checkout (jobs locales de
`factory/jobs`):

```text
baseline: 20 jobs on this machine, 20 finished, 20 merged
cost per merged PR: $9.57 ($191.49 over 20 finished jobs with known cost, divided by 20 merged with known cost; 0 merged without cost left out)
cost per job (median): $8.51
rounds per job (median): 1 (20 jobs)
first-pass yield (GATE: PASS in round 1): 14/20 (70%)
usage by role, median per job (0 finished jobs with usage, without usage: 20):
  n/a (no finished job has usage_by_agent; run `job <id> sync` while its transcripts exist)
orchestrator (apart, never split across jobs): Claude 12 sessions, $233.03 (upper bound); Codex: not reported
```

Lectura honesta: los 20 jobs son anteriores a `usage_by_agent`, así que **no hay
tokens ni llamadas a herramientas por rol todavía**; solo costo, rondas y
first-pass yield. No se corrió `job <id> sync` sobre los jobs viejos para no
reescribir su estado ni disparar el envío de snapshots. La base de tokens y
herramientas empieza con los jobs que se sincronicen desde este cambio en
adelante.
