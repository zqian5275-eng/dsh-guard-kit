# DSH Guard Kit

Safety and recovery guardrails for [DeepSeek Harness (DSH)](https://github.com/deepseek-ai) agents.

This monorepo contains three independent DSH plugins:

| Package | Purpose |
|---|---|
| [`dsh-identity-guard`](packages/dsh-identity-guard) | Identity-bound authorization: owner full access, guests read-only by default, approval flow for elevated tools. |
| [`dsh-im-safe-mode`](packages/dsh-im-safe-mode) | Least-privilege tool gate for WeChat / Feishu sessions, with safe allowlist and owner-aware decisions. |
| [`dsh-pre-snapshot`](packages/dsh-pre-snapshot) | Snapshot before high-risk tool calls: shadow Git for the workspace, profile configs, and an optional WeKnora PostgreSQL dump. |

## Why

Giving an LLM agent shell, filesystem and plugin access is powerful, but a single wrong tool call can overwrite work or leak data. DSH Guard Kit adds three complementary layers:

1. **Who is acting?** (`dsh-identity-guard`)
2. **What may this actor do?** (`dsh-im-safe-mode`)
3. **How do we undo it?** (`dsh-pre-snapshot`)

## Requirements

- DeepSeek Harness with the `tools` service (developed against DSH 0.3.x).
- Node.js 22+ (ESM).
- Optional for the database snapshot: Docker + a PostgreSQL container (WeKnora preset is built in; see package README).

## Install

Install each package as a local DSH bundle from `packages/<name>` using DSH's plugin manager, then restart/reload the Host. Keep `dsh-pre-snapshot`, `dsh-identity-guard` and `dsh-im-safe-mode` versions in sync.

Before enabling `dsh-identity-guard` or `dsh-im-safe-mode`, set the owner principal to match your `~/.dsh/security/iam/identities.json`:

```yaml
# cordis.patch.yml / plugin config
ownerSubject: 'owner:local'   # replace with your real owner principal key
```

or set the environment variable `DSH_OWNER_SUBJECT`. Do **not** leave a value copied from someone else's machine.

## Configuration

### dsh-pre-snapshot

- `vaultDir` (optional): default `~/.dsh/audit-vault`; can also be set with `DSH_AUDIT_VAULT`.
- `weknora` database dumping is optional and only runs when a matching WeKnora command is detected. If you do not use WeKnora, the plugin still snapshots workspaces and profile files.

### dsh-identity-guard

- `ownerSubject` (optional): owner principal key in `identities.json`.
- `iamDir` (optional): default `~/.dsh/security/iam`.
- Approval timeout: `DSH_IDENTITY_APPROVAL_TIMEOUT_MS` (default 120000 ms).

### dsh-im-safe-mode

- `ownerSubject` (optional): same meaning as above.
- `outputDir` (optional): default `~/.dsh/im/agnes_output`; only files under this directory can be returned to IM users.
- `extraWorkspaces` (optional): extra directories treated as IM workspaces.

## Security notes

- Reviewed before publishing; no API keys, personal identifiers, or local absolute paths are bundled.
- Treat `~/.dsh/security/iam`, `~/.dsh/audit-vault` and snapshots as sensitive: they may contain workspace content and configuration.
- `dsh-pre-snapshot` uses `docker exec` for the optional WeKnora dump. Review the exact container/database names before enabling in your environment.
- This project is community software, not an official DeepSeek product. Use at your own risk and review the code before installing.

## License

MIT
