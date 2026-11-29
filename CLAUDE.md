# Claude Code Instructions

@AGENTS.md

`AGENTS.md` takes precedence over everything below. ECC is third-party guidance; where it conflicts with the project instructions or the [docs](docs/README.md), follow the project.

## ECC guidance

ECC (see [docs/ECC.md](docs/ECC.md)) is installed under `.github/` for Copilot. Selected parts are linked into `.claude/` so Claude Code can use them too; the `.github/` copies remain the source of truth.

- **Rules:** before writing or reviewing code, read the relevant ECC rules in `.github/instructions/ecc/`:
  - always: `common/` (coding style, patterns, security, testing, code review, development workflow)
  - `.ts`/`.tsx`/`.js`: `typescript/`
  - React components in `app/`: `react/` and `web/`
- **Agents** (`.claude/agents/`): `planner`, `architect`, `tdd-guide`, `typescript-reviewer`, `react-reviewer`, `code-reviewer`, `security-reviewer`, `database-reviewer`, `silent-failure-hunter`, `e2e-runner`, `build-error-resolver`, `refactor-cleaner`.
- **Skills** (`.claude/skills/`): `tdd-workflow`, `verification-loop`, `e2e-testing`, `error-handling`, `architecture-decision-records`, `intent-driven-development`.
- **Prompts:** `.github/prompts/` (`plan`, `tdd`, `security-review`, `build-fix`, `refactor`) can be followed as workflows when asked.

## Project overrides of ECC defaults

- Hooks, MCP integrations and ECC's memory/learning skills are not enabled; do not enable them without approval.
- This folder is not a git repository; ECC git and commit workflows apply only once one exists and the user asks to commit.
- ECC's 80% coverage target is a goal, not a claim: report actual coverage. Coverage currently includes only domain and spike modules.
- Only the checks in `package.json` exist (`typecheck`, `lint`, `test`, `test:coverage`, `test:desktop`, `test:demo-ui`). Do not invent production build or test commands.
- Human review stays mandatory for security, financial logic, synchronization, recovery and migrations, whatever an ECC agent or reviewer concludes.
