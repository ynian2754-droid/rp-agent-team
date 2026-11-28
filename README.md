# RP Agent Team for ElecKoi

**Build configurable character cognition teams for roleplay.** Give each agent its own knowledge, memory, model, tools, triggers and authority, then let the team produce one reply inside the normal ElecKoi chat.

Version **0.9.0** adds role-scoped knowledge, citation checking, presentation tracking, verified excerpts and archives, and atomic state submissions. Configure these capabilities in the author editor and use Rehearsal Check to inspect effective prompts, scoped records and citation choices from saved state and a sample handoff. This check is read-only and makes no model calls. [Changelog](CHANGELOG.md) · [Runtime contract](docs/adaptation-0.5.0/CONTRACT.md) · [Installation guide](docs/install-guide.zh-CN.md)

RP Agent Team `0.9.11` targets ElecKoi `0.3.3` for Windows x64 with DSH `0.2.2-rc.3`. Use the matching host supplement for transactional turn state, durable receipts, archive identity mapping, scoped tool declarations, headless rehearsal and trajectory integration. [ElecKoi v0.3.3](https://github.com/eleckoi/ElecKoi/releases/tag/v0.3.3) · [Compatibility](COMPATIBILITY.md)

## Install

1. To build the 0.9.11 archive, install the dependencies and run `pnpm pack:dshbundle`.
2. Build ElecKoi v0.3.3 with the corresponding host supplement. Open an independent profile for v0.3.3 and import `rp-team-dsh-roleplay-team-0.9.11.tgz` in the DSH plugin manager. [Earlier host supplements](host-patch/README.md) · [Historical installation and upgrade notes](docs/install-guide.zh-CN.md)
3. Open a roleplay chat and enable **角色团队** in the composer. Disable it any time to return to ordinary chat on the next turn.

### Download presets · 预设下载

Import a `.rp-team.json` file in ElecKoi under **角色团队 → 预设**. The existing 「经历」 standard `0.3.24-rc12` and enhanced `0.3.27-rc12` files require RP Agent Team 0.9.8 or later and can be imported into 0.9.11. [Preset repository](https://github.com/ynian2754-droid/rp-agent-team-presets) · [Download public presets and scenarios as a ZIP](https://github.com/ynian2754-droid/rp-agent-team-presets/archive/refs/heads/main.zip)

Read the [creator manual in Chinese](docs/user-manual.zh-CN.md) or the [full authoring guide](docs/authoring-0.4.0.md) before building a preset. The three-member reading-room preset exercises all five 0.9.0 declarations and can be imported from the file. The examples folder also contains rehearsal scenarios. [Reading-room preset](examples/knowledge-ledger-minimal.json) · [Examples](examples/)

## What it does

- Define any number of agents without fixed built-in job types.
- Control triggers, visible context, communication, state access, tools, execution and who may publish the reply.
- Give a handoff its own native submission arguments, a separate reply schema, and prompt sections tied to the inbound handoff.
- Join parallel verdicts before publication and assign retry or redo rules to waiting handoffs.
- Rehearse author-written multi-turn inputs in a separate DSH profile and compare two configurations from the same frozen chat snapshot.
- Share presets and reusable components with stable parameter bindings.
- Let agents search permission-checked team memories and see records according to what their characters know.
- Validate citations and excerpts against authorized evidence, submit state changes as a batch, and derive ledger status from the published reply.
- Limit each run by real model request count, provider-reported tokens and elapsed time.
- Inspect real model requests, tool calls and results in the host's trajectory view.

## Build from source

Requirements: Node.js 22 or later and pnpm 11.22.0.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm test
pnpm pack:dshbundle
```

The packaging command writes the installable archive into `DSHbundle/`. Generated bundles and build output stay out of Git.

## Team panel and UI preview

The Team panel beside the chat has five tabs: **本轮** (this turn's result, who took part and why, the published body, the next turn's forecast), **队伍** (members with six tabs each — prompt, model, when it runs, what it sees, collaboration, access — plus usage parameters and team settings), **预设** (export, import into the draft, examples, preset library, components), **试演** (a free configuration check without model calls, and real-model rehearsal) and **状态** (state values, memories and history). The “协作概览” link under a Team reply opens 本轮; member rows link into the host trajectory.

An offline UI preview with synthetic fixtures needs no model or host:

```sh
pnpm preview:build
pnpm preview:serve
```

Query parameters: `run=working|awaiting_commit|complete|failed|cancelled`, `page=run|team|presets|trial|state` (the old names `config|preview|library` still work), `c=2|3` (chat B, or chat C shaped like a four-member periodic/on-request team), `w=narrow|wide`, `theme=dark`, `lang=en`, `fail=enable` (the host refuses the team switch), `fail=retry` (the host withholds retry because the config changed). The preview is design evidence only; check native trajectories and request details in ElecKoi itself.

See [Development and release](docs/development.md), [the exact host patch](host-patch/README.md), and [the changelog](CHANGELOG.md).

## License

RP Agent Team is distributed under [AGPL-3.0-or-later](LICENSE). ElecKoi-derived host changes in `host-patch/` retain the ElecKoi repository's applicable AGPL terms. See [NOTICE.md](NOTICE.md).
