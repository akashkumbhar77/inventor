# ECC Project Installation

ECC is an external collection of agent instructions and workflows. This workspace contains its project-local Copilot adapter and VS Code prompt files; it is not the full Claude Code plugin.

## Installed Source and Scope

- Source: [affaan-m/ECC](https://github.com/affaan-m/ECC), upstream commit `4adeee6732a12d1540f49a4d50a38ce8c97f9a53` from the repository's main branch. This is an unreleased checkout even though its version file reports `2.2.3`.
- The published `ecc-universal@2.2.3` package did not recognize the `copilot` install target. The newer checkout was used for its project-local adapter instead.
- Adapter: `copilot`, profile `minimal`, with hooks declined. Managed install metadata is in [ECC install state](../.github/ecc-install-state.json).
- The adapter placed adapted instructions, agents, skills and selected helper scripts under `.github/`. It did not configure hooks or MCP servers. The existing [project instructions](../AGENTS.md) remain in place and take precedence over conflicting third-party guidance.
- The five upstream VS Code Chat prompts were copied separately to `.github/prompts/`; they are not managed by the adapter's install-state file. ECC's [MIT license](../.github/ecc/LICENSE) is included separately.

The upstream repository describes GitHub Copilot Chat support as instruction and prompt based, with a separate beta adapter for Copilot CLI. It does not provide Claude Code hook or command parity. Discovery of individual adapted skills and agents depends on the Copilot client and configuration; it has not been verified for every client here.

## VS Code Prompts

The installed prompts are `/plan`, `/tdd`, `/security-review`, `/build-fix` and `/refactor`. Start a new chat or reload VS Code if they do not appear in the prompt picker. They are upstream workflows, not evidence that production tests or build commands already exist. Follow the project-specific [test plan](TEST_AND_ACCEPTANCE.md), approval rules and applicable instructions when using them.

## Verification and Maintenance

The adapter's `doctor --target copilot` reported no issues after installation. Prompt files and license were checked against the selected upstream checkout. This verifies installation state and file identity, not a complete security audit or successful execution of every agent and skill.

The installation used a temporary checkout and temporary Node dependencies, not a globally installed ECC CLI or project application dependency. Those temporary paths may disappear. To inspect, update or uninstall the adapter later, use a reviewed ECC checkout and its documented managed lifecycle; review its dry run and preserve project-authored files. The separately copied prompts and license are outside the managed install state and require separate review and removal. Do not enable hooks, MCP integrations, production migrations or deployments without the appropriate review and approval.