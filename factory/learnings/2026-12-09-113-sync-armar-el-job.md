# Learning: 113-sync-armar-el-job
Issue: #113 · Outcome: merged · Rounds: 1 · Finished: 2026-12-09 · Engine: 0.4.0 · Guidance: 96272ac4f018
## Gate
- round 1: FAIL (retry 1: Checks (full mode): exit 1 in 11m 9s)
- round 1: FAIL (retry 2: Visual check: FAIL)
## Lessons
- Si el copy fijado de un contrato difiere del spec, anotar la diferencia en el spec antes de construir evita desviaciones.
## Guidance used
- guidance/eminzo-ai-factory/CLAUDE.md: test primero (los tests cubren cada AC), docs en el mismo commit, commits convencionales sin atribución de IA, sin depe…
## Guidance conflicts
- None
## Spec deviations
- factory/dashboard.css changed (two rules) to pass the visual check the gate runs; not in the spec's Design table. No behavior change.
- La copia fijada manda sobre el spec (Assumptions) en tres puntos, que son diferencias entre el spec y las fixtures:
- El schema valida un lote (schema_version, batch_id, priority, events[]) y las fixtures son un evento suelto. validateSnapshot envuelve el evento en un lote y…
- person_merge (AC-3, Design): las fixtures lo omiten cuando el job no lo tiene (7 de 8). El snapshot lo escribe como booleano solo cuando el job tiene la clav…
- stage_log (AC-1 contra AC-4): la fixture without-merged-at no tiene stage_log, pero AC-4 pide el sembrado de stageLogOf para un job sin él. El motor siembra…
- blockers: una ronda cuyos conteos son todos 0 no se escribe y, sin rondas, no se escribe blockers (la fixture simple no lo tiene aunque su origen tiene revie…
- validateSnapshot y todas las claves usan el schema tal como viene: ninguna palabra clave fuera de la lista del spec apareció (usa $schema, format: uuid y dat…
## Product map impact
- None
