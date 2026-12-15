# Learning: 145-soportar-una-rama-base
Issue: #145 · Outcome: merged · Rounds: 2 · Finished: 2026-12-15 · Engine: 0.4.0 · Guidance: 79c302c44df8
## Gate
- round 1: FAIL (retry 1: Checks (full mode): exit 1 in 12m 27s)
## Reviews
- round 1 code: CHANGES. [blocker] cli/src/pin.js:~100: el respaldo que pregunta a gh por la rama por defecto usa --json baseBranchRef -q .baseBranchRef.name;…
## Guidance used
- guidance/eminzo-ai-factory/CLAUDE.md: commits convencionales, sin atribución de IA.
## Guidance conflicts
- None
## Spec deviations
- factory/templates/agents.json (no está en la tabla Design): regla nueva del builder, porque el agente generado no incrusta el rol y AC-8 pide que nombre las…
- test/config-base-guard.test.js (AC-5): no revisa los archivos de protected_tests, porque test/route.test.js copia la config sin base y no se puede editar.
- pin --base: no se agregó; pin sigue a config.base (Design y AC-1 solo cambian enable).
## Product map impact
- None
