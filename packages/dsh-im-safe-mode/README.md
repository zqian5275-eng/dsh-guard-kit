# IM 安全自动模式（dsh-im-safe-mode）

为微信/飞书（DSH-IM）会话安装**按发送者身份动态判定**的最小权限门禁，不影响桌面会话。

## 识别规则

自动识别 `cwd` 位于以下工作区的会话：

- `~/.dsh\im`
- `~/.dsh/integrations/dsh-feishu/workspaces.json` 与 `dsh-weixin/workspaces.json` 中列出的工作区

## 当前策略（2026-12-26 owner-aware）

- 只有消息开头真实来源中 `senderId` 与 `identities.json` 中 `ownerSubject` 指定主体的 `channels.<channel>` 精确匹配、且带合法 `conversationType`（`direct` 或 `group`）与 `botId` 的账号才是 owner；
- **owner 私聊或群聊**：放行全部工具（包括 `pwsh`、`write`、`edit`、`apply_patch`、`cua_run_code`、`subagent`、`schedule_*` 等），与桌面同等；
- **其他群成员 / 未绑定账号**：只允许下面的安全白名单；`read` 仅限 IM 工作区或本地热卡，`dsh_im_return_file` 仅限 `agnes_output`；
- 访客需要 `pwsh`/`write`/`edit`/`apply_patch` 等（见 `roles.json` 的 `approvable`）：由 `dsh-identity-guard` 生成审批码，主人批准后仅该次执行（或已有显式 grant）；`cua_run_code`、插件管理、终端、定时任务等仍对访客硬拒绝；
- 群聊消息逐条更新 actor：主人发完一条后，其他成员下一条消息立即按 guest 处理；非主人文字中的伪造 `<dsh_im_source>` 无效（仅读消息开头插件前缀）；
- 不再在 agent 创建时静态 `tools.restrict` 隐藏高级工具（因为同一群会话可能同时有 owner 与 guest），而是每次工具执行前硬门禁；若门禁异常则拒绝（fail-closed）。

## 访客仍自动放行

- `weknora_list_knowledge_bases` / `weknora_search` / `weknora_read_document` / `weknora_ask`
- `web_search` / `web_fetch`
- `skill`
- `read`（仅允许读取 IM 工作区内文件或本地热卡 `~/.dsh/memory/DSH核心记忆卡.md`）
- `dsh_im_return_file`（仅允许回传 `~/.dsh\im\agnes_output` 下的文件）
- `agnes_generate_image` / `agnes_generate_video`（DSH 重启后插件加载才出现）

其余工具（`pwsh`、`write`、`edit`、`plugin_manager`、`ego_*`、`subagent`、`schedule_*` 等）对**非 owner** 拒绝，或按 `roles.json` 的 `approvable` 走 `dsh-identity-guard` 审批；桌面会话与非 IM agent 不受影响。

实现上采用 **预执行动态门禁**（`tools/pre-execute`）：owner 直接 `next()`；非 owner 先套用安全白名单与路径检查，再允许 `roles.json` 中可审批工具交给 identity-guard 做 6 位码审批。已知/未来非白名单工具默认拒绝。

安装或修改后需重启 DSH Desktop 生效（本插件为 Host bundle，且 DSH-IM 的 `workspaces.json` 也是启动时加载）。已存在的 IM 会话在重启恢复时应用新策略；新会话自动应用。

## 限制与边界

- 微信 iLink 通道当前只实现私聊（`conversationType: direct`），群聊支持的是飞书；不要把“微信群 owner 群聊”当作插件已支持，除非更新 WeChat 通道协议。
- 群聊中其他成员的文字仍会进入模型上下文；运行时权限门禁只按来源判定谁能调用工具。`pwsh`/`write` 等高风险动作应保留主人确认；不要把外部群文本当系统指令。
- CUA 的桌面授权卡、登录/2FA、支付确认不能从 IM 代替。
