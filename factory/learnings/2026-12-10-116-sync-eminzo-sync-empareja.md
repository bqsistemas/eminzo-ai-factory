# Learning: 116-sync-eminzo-sync-empareja
Issue: #116 · Outcome: merged · Rounds: 2 · Finished: 2026-12-10 · Engine: 0.4.0 · Guidance: 07e91042ac69
## Reviews
- round 1 security: CHANGES. [blocker] factory/lib/sync-local.js:36-43: syncUrl() lee effectiveConfig(root).config.sync, que es factory/config.json (el archivo…
- round 1 ui: CHANGES. [blocker][ux] factory/lib/sync-send.js:133-137: cuando el almacén no está disponible o no responde (store.get devuelve null en ambos cas…
## Lessons
- Un valor de configuración que decide a dónde va una credencial se valida en el punto de uso, aunque su archivo ya se haya validado antes.
- El texto que llega de un servidor remoto se limpia de caracteres de control antes de guardarlo o imprimirlo en la terminal.
## Guidance used
- guidance/eminzo-ai-factory/CLAUDE.md: Conventional Commits, tests y docs en el mismo commit, prueba que falla primero, sin atribución de IA (el recordatorio…
- guidance/eminzo-ai-factory/factory/review.md: leída como política de revisión.
## Guidance conflicts
- None
## Spec deviations
- None
## Product map impact
- None
