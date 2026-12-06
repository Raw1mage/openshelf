# Handoff: refactor_idef0-modularization

## Execution Contract

- Decompose `/home/pkcs12/projects/openshelf` (`app/`) per `idef0.json` Mode B plan without changing business behavior, then verify static gates (`plan-validate --placeholders block`, `plan_check`, `node --check`) and runtime smoke + full `pytest` suite (`>= 509 passed, 0 failed`), and upload measured before/after delta ledger to `gdrive:products/cmsai/metrics/`.

## Required Reads

- `plans/refactor_idef0-modularization/idef0.json`
- `plans/refactor_idef0-modularization/design.md`
- `plans/refactor_idef0-modularization/tasks.md`

## Stop Gates In Force

- Do NOT commit, push, or restart live Docker/CT105 services before Duty Officer `★main` verification.
- Do NOT create `CODE_MAP.md` or modify `.specbase/*.sqlite`.
- Preserve existing uncommitted edits in `app/static/index.html`, `app/static/reader.html`, and `app/static/js/app.js`.

## Execution-Ready Checklist

- [x] Baseline `pytest` measured (`509 passed, 27 skipped, 0 failed`).
- [x] Baseline `app/` file and symbol inventory captured via CLI AST/regex scanner.
- [x] `idef0.json` SSOT hierarchy authored and `.state.json.module_contract` opted in.
