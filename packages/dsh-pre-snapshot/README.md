# dsh-pre-snapshot

Host 插件，在 `tools/pre-execute` 最前面执行，为高风险工具调用创建可回滚快照：

- `write` / `edit` / `apply_patch` / `pwsh` / `terminal_send` / `cua_run_code`：先把工作区快照进影子 Git 仓库（`~/.dsh/audit-vault\snapshots\workspace\<hash>\repo.git`），不碰项目自身 git。**优先使用工具参数里的 `workdir`（也识别 `work_dir`/`cwd`/`workingDirectory`；相对路径按会话工作区解析）；没有显式 workdir 时回退到会话登记的工作区。**
- `plugin_manager` 或疑似修改 profile 的 `pwsh` / `cua_run_code`：备份 profile 的 `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`、`cordis.patch.yml`。
- `pwsh` 命令里出现 WeKnora `psql`/SQL 写操作（或 `WeKnora-postgres` + SQL 写关键字）时：先 `pg_dump -Fc` 导出 WeKnora 库到 `snapshots\weknora\<id>.dump`；导出失败会 **deny 该工具调用**。
- 每次快照写入 `snapshots\manifest.jsonl`，并把 `sessionId|callId → snapshotIds` 写到 `snapshots\by-call.json`；审计采集器会把快照 ID 附到 `tool.call` 记录。
- WeKnora 数据库 dump 体积较大（当前约 278MB/份），只保留最近 5 份，自动清理更旧的；profile 配置快照很小，保留全部。

限制：工作区快照按用户消息/工具调用粒度、不含未跟踪的巨型缓存/排除目录；不能覆盖 `pwsh` 任意命令的所有隐式副作用；跨进程/OS 级隔离不在本插件范围。
