# Eminzo con Codex

Cómo funciona el adaptador de Codex, qué es portable y qué sigue acoplado a Claude Code. Volver al [README](../README.md).

## Compatibilidad con Codex

La factory conserva una **spine portable** y ahora incluye un adaptador nativo
para Codex. Claude Code sigue usando `/eminzo-factory`; Codex usa `$eminzo-factory`. Ambos
leen y actualizan los mismos archivos de trabajo y ejecutan los mismos scripts
de transición.

La identidad instalada es `eminzo-factory`: los agentes viven bajo nombres
`eminzo-*` y las skills canónicas están en `.claude/skills/eminzo-factory` y
`.agents/skills/eminzo-factory`. El instalador empaqueta únicamente esas skills
canónicas; las skills `factory` heredadas que quedan en este repositorio no se copian
a los repos nuevos.

### Qué ya es portable

- `factory/lib/job.js`: estados, worktrees, transiciones, PRs y merge.
- `factory/lib/route.js`: reviewers por riesgo y superficie.
- `factory/lib/gate.js`: gate determinista y tests protegidos.
- `factory/bin/job`, `gate`, `route` y `setup`.
- GitHub como cola y frontera de confianza.
- `factory/jobs/<id>/job.json` y `factory/board.json` como estado compartido.

### Qué está acoplado a Claude Code

- `.claude/skills/eminzo-factory/SKILL.md` define `/eminzo-factory run`, `/eminzo-factory issue` y
  `/eminzo-factory rework`, además de la orquestación en background.
- `.claude/agents/eminzo-*.md` son envoltorios finos: frontmatter, herramientas, hooks y
  aliases de modelos de Claude (`opus`, `sonnet`, `haiku`, `fable`). El cuerpo de
  cada rol vive en `factory/roles/<rol>.md`, compartido con Codex.
- El worker usa los hooks `Stop` y `PreToolUse` del frontmatter de su agente Claude (`ensure-output --stage`, guardas de etapa y de tests).
- `factory/lib/util.js` busca transcripts en `~/.claude/projects`.
- `factory/lib/cost.js` interpreta JSONL de transcripts Claude.

### Implementación actual

- `.agents/skills/eminzo-factory/SKILL.md` implementa `$eminzo-factory run`, `$eminzo-factory issue`,
  `$eminzo-factory add` y `$eminzo-factory rework` reutilizando `factory/bin/job`, `gate` y
  `route`. No duplica la máquina de estados.
- `factory/config.json` conserva el routing Claude y agrega `providers.codex`.
  Un job Codex se crea con `factory/bin/job new <issue> --provider codex`; al
  pasar intake, el proveedor y los modelos resueltos quedan persistidos en
  `job.json`.
- `.codex/agents/*.toml` registra los agentes de la factory como subagentes
  Codex: el worker (`eminzo-worker`), los cuatro reviewers y el approver. Cada perfil
  referencia el cuerpo del rol en `factory/roles/` y conserva sus límites de
  lectura/escritura y protocolos de primera línea. Los roles de etapa (`intake`,
  `spec-writer`, `builder`) no tienen perfil: el worker los recibe con
  `factory/bin/job <id> prompt --with-role`.
- **Un worker por etapa.** Codex no puede continuar un subagente, así que la skill
  lanza un worker nuevo por cada etapa y ronda de build:
  `factory/bin/job <id> worker started stage`, luego `eminzo-worker` con
  `factory/bin/job <id> prompt --with-role --resume`. La línea `Attempt:` del prompt es la
  marca con la que debe terminar el archivo de salida, y `factory/bin/job <id> check`
  es la autoridad sobre ese archivo (sin hook `Stop`).
- **Codex todavía no puede crear jobs.** `job new` (también con `default_provider: codex`),
  `job new --provider codex` y `job <id> provider codex` se rechazan con
  `codex cannot build yet: its OS sandbox is not verified`, y el motor se niega a entrar en
  build sin un sandbox del SO verificado. Sandbox de Codex verificado en macOS, sin
  verificar aún su uso por subagente; el detalle está en `docs/worker-first/audit.md`.
- Los reviewers se lanzan en paralelo y el adaptador espera todos los archivos
  antes de avanzar. El gate sigue siendo la autoridad determinista y los merges
  siguen pasando por `factory/bin/job`.
- Claude y Codex pueden reanudar el mismo `job.json`; no deben ejecutar el mismo
  job simultáneamente porque todavía no existe un lease entre procesos.

### Limitaciones conocidas y siguiente fase

- `factory/lib/cost.js` solo interpreta transcripts JSONL de Claude. Un job
  ejecutado desde Codex puede mostrar `$0.00` aunque su uso no haya sido medido;
  ese valor **no** debe interpretarse como costo verificado. La siguiente fase
  debe agregar un adaptador de usage por proveedor y mostrar `unknown` cuando no
  exista una fuente confiable.
- El routing Claude conserva aliases (`opus`, `sonnet`, `haiku`, `fable`). Codex
  usa los IDs configurados en `providers.codex` (`gpt-6-luna` y
  `gpt-6.1-sol`); su disponibilidad depende de la cuenta, plan y cliente, por
  lo que deben validarse antes de ejecutar una cola real.
- Las comprobaciones completas corren solo en el gate (`factory/bin/gate`), una vez por
  ronda. El builder corre únicamente los archivos de test que escribió o cambió, y la skill
  pasa de un build `READY` directo a `job <id> to gate`, sin correr el nudge.
  Los hooks de Codex siguen sin verificarse para subagentes (ver `docs/worker-first/audit.md`):
  mientras tanto el texto del rol y `job <id> check` son sus barreras. Claude suma el hook
  `PreToolUse` `guard-tests`, que rechaza `factory/checks.sh`, el nudge y los comandos de suite completa.
- No se agregó persistencia ni una migración a Agents API: GitHub, worktrees,
  scripts y artefactos de etapa siguen siendo la frontera compartida.

La compatibilidad está cubierta por `test/codex-factory.test.js` y
`test/codex-routing.test.js` (skill, perfiles, routing por proveedor, persistencia del
modelo), `test/provider-parity.test.js` (mismos comandos del motor, marcadores de reglas,
referencias y contratos de etapa en ambos runtimes) y `test/size-limits.test.js` (tope de
tamaño de las skills, sus referencias y los roles).

Referencias oficiales: [skills de Codex](https://learn.chatgpt.com/docs/build-skills),
[subagentes y agentes personalizados](https://learn.chatgpt.com/docs/agent-configuration/subagents)
y [modo no interactivo](https://learn.chatgpt.com/docs/non-interactive-mode).

Watch it on the dashboard:

```sh
factory/bin/dashboard 8000
open http://localhost:8000/dashboard.html         # live board
open http://localhost:8000/dashboard.html?demo    # sample data
```
