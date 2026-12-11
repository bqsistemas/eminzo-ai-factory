# Ajustes a los agentes de la factory

Dic 10, 2026

Revisión de los agentes de la factory contra el artículo de Anthropic "Unhobbling agent harnesses". Su idea central: la estructura que se puso alrededor del modelo para compensar debilidades de modelos anteriores (reglas fijas, pasos de verificación, roles rígidos, prompts largos) termina frenando a un modelo más capaz y encareciendo el trabajo. El objetivo es que los agentes trabajen más rápido y más barato **sin perder el proceso de Eminzo ni la evidencia de cada job**.

## Lo que NO se toca

- Worktree aislado por job, rama `factory/<job-id>` y hasta 3 jobs en paralelo.
- Hooks: `protect-tests`, `guard-tests` y el Stop hook `ensure-output`.
- El gate con `checks.sh`, `max_rounds` y `checks.max_gate_retries`.
- `build.md` en cada ronda y su traspaso a `round-<n>/build.md`. Es la evidencia del recorrido, y la leen los revisores, el approver y el dashboard.
- El mapa de guidance fijado por job y su orden de prioridad. `omitClaudeMd: true` es a propósito: las guías del repo llegan por el mapa.
- La decisión del intake y su `## Scope`; el revisor de seguridad con Opus; la escalada a un humano de los cambios sensibles.

## Fase 1 (este PR)

| Cambio | Dónde | Por qué |
|---|---|---|
| El wrapper de Claude ya no pide `head -1` sobre el archivo de salida | `factory/templates/agent-shared.md`, `cli/src/adapters.js` | El Stop hook `ensure-output` ya lo garantiza: era una verificación duplicada. Codex no tiene hooks y mantiene el paso. |
| `TodoWrite` en el builder | `factory/templates/agents.json` | Una lista de tareas con un ítem por criterio AC, que el builder arma y ajusta. |
| Línea `Budget:` en el prompt del builder | `factory/lib/job.js` | El agente sabe en qué ronda va y cuántos reintentos de gate le quedan, y dosifica el trabajo. |
| Objetivo y criterio de terminado al inicio del rol del builder | `factory/roles/builder.md` | El rol dice qué y por qué; los pasos fijos quedan solo donde el orden importa. |
| Sección `## Problems` en `build.md` | `factory/roles/builder.md`, `factory/roles/approver.md` | El builder reporta problemas del entorno (archivos faltantes, credenciales, herramientas que fallan sin error claro) en vez de improvisar. El approver los pasa al humano al escalar. |
| `## Files seen` en `intake.md` | `factory/roles/intake.md`, `factory/roles/spec-writer.md` | El spec writer arranca desde los archivos que el intake ya confirmó, en vez de buscar desde cero. |
| Bash de solo lectura para el spec writer | `factory/lib/read-only-bash.js`, `factory/bin/read-only-bash`, `factory/templates/agents.json` | Explora repos grandes con `git grep`, `git log` o `rg` en una llamada en vez de muchas. Un hook rechaza cualquier comando que escriba, y falla cerrado. |

## Fase 2 (después de medir)

Estos cambios dependen de datos. Primero hay que correr `eminzo profile` sobre los últimos jobs medianos y grandes, y medir costo, minutos por etapa, rondas, fallas de gate y tasa de merge.

1. **Recortar el rol del builder** de unas 1,600 a unas 600 palabras. Los casos raros (multi-repo, diseños, `Rework:`, lane xs) pasan a fragmentos que el motor agrega solo cuando el prompt trae esa línea.
2. **Recortar el template de `build.md`** a lo que alguien consume; `## Commits` lo generaría el motor desde git.
3. **Modelo del intake.** Hoy es Fable en todos los jobs. Probar Opus, o Sonnet con esfuerzo alto, y comparar las decisiones.
4. **Rangos de líneas en `## Design`.** Hacerlos opcionales, después de revisar el overlap entre jobs, que hoy usa las rutas exactas de `## Design`.
5. **Recortar los roles del intake (unas 1,400 palabras) y del spec writer (unas 1,900)** con el mismo criterio.
6. **Revisor de UI** (unas 2,000 palabras, con Haiku): dejarlo en lo que `factory/bin/visual` no detecta.
7. **Revisor de UX:** en noviembre tuvo 0 bloqueos en 52 ejecuciones. Si sigue igual, hacerlo opcional o más barato.
8. **Skill orquestador** (unas 8,000 palabras): sacar los casos raros a archivos de referencia.
9. **Parámetro de esfuerzo según el riesgo** en `routing`, después de verificar que el subagente de Claude Code lo acepta.
10. **Idea:** en issues claros de tamaño medio, un solo agente para intake y spec.

## Pendiente de verificar

- Si un subagente de Claude Code puede lanzar sus propios subagentes.
- Si el frontmatter o el spawn del subagente aceptan el parámetro de esfuerzo.
- El tamaño del mapa de guidance por job.
