import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const name = 'dsh-im-safe-mode';
export const inject = ['tools'];

const DEFAULT_IM_DIR = path.join(os.homedir(), '.dsh', 'im');
const DEFAULT_OUTPUT_DIR = path.join(DEFAULT_IM_DIR, 'agnes_output');
const HOT_CARD = path.join(os.homedir(), '.dsh', 'memory', 'DSH核心记忆卡.md');
const WORKSPACE_FILES = [
  path.join(os.homedir(), '.dsh', 'integrations', 'dsh-feishu', 'workspaces.json'),
  path.join(os.homedir(), '.dsh', 'integrations', 'dsh-weixin', 'workspaces.json'),
];
const IAM_DIR = path.join(os.homedir(), '.dsh', 'security', 'iam');
// Configure to match the owner principal key in ~/.dsh/security/iam/identities.json
let ownerSubject = process.env.DSH_OWNER_SUBJECT || 'owner:local';

export const AUTO_ALLOW_NAMES = new Set([
  'read',
  'weknora_list_knowledge_bases',
  'weknora_search',
  'weknora_read_document',
  'weknora_ask',
  'web_search',
  'web_fetch',
  'skill',
  'dsh_im_return_file',
  'agnes_generate_image',
  'agnes_generate_video',
]);

// Known non-allowlisted tools from the profile's full catalog. `deny` may name
// tools before they are registered, so late-loaded admin/automation tools stay
// hidden too. Any unexpected future tool is still stopped by the pre-execute gate.
const STATIC_DENY_NAMES = [
  'apply_patch', 'approve_agent_action', 'ask_user_question',
  'astron_skillhub_check_availability', 'astron_skillhub_check_update',
  'astron_skillhub_disable', 'astron_skillhub_enable', 'astron_skillhub_install',
  'astron_skillhub_list_installed', 'astron_skillhub_operation', 'astron_skillhub_search',
  'astron_skillhub_uninstall', 'astron_skillhub_upgrade', 'check_design', 'codebuddy_ask',
  'compare_design', 'cordis_inspect', 'cordis_inspect_list', 'cordis_inspect_query',
  'create_goal', 'create_worktree', 'cua_run_code', 'dsh_im_group_file', 'dsh_im_group_history',
  'edit', 'ego_auth_flush', 'ego_captcha', 'ego_cdp', 'ego_check', 'ego_cli', 'ego_click',
  'ego_dialog', 'ego_doctor', 'ego_download', 'ego_drag', 'ego_fill', 'ego_help', 'ego_hover',
  'ego_http', 'ego_js', 'ego_key', 'ego_login_import', 'ego_navigate', 'ego_page_info',
  'ego_read_element', 'ego_replay', 'ego_screenshot', 'ego_script', 'ego_scroll', 'ego_select',
  'ego_snapshot', 'ego_space_close', 'ego_space_open', 'ego_status', 'ego_tabs', 'ego_upload',
  'ego_verify', 'ego_wait', 'ego_wait_for_human', 'ego_wait_for_response', 'ego_wait_for_selector',
  'ego_wait_for_url', 'enter_worktree', 'exit_worktree', 'extract_design_system',
  'fetch_expert_assets', 'find_components', 'find_icons', 'find_photos', 'get_goal', 'glob',
  'grep', 'guizang_library_add', 'guizang_voice', 'handoff_design',
  'hindsight_capture_initiative', 'hindsight_diagnose', 'hindsight_ingest_document',
  'hindsight_list_pages', 'hindsight_read_page', 'hindsight_reflect', 'hindsight_search_pages',
  'hindsight_sync_status', 'job_kill', 'job_list', 'job_output', 'list_agents',
  'list_subagent_models', 'list_t_experts', 'load_workspace_dependencies', 'look_design',
  'modlens_read_image', 'pick_style', 'plugin_manager', 'plugin_market', 'present',
  'preview_page', 'pwsh', 'read_design_changes', 'read_image', 'save_frame', 'schedule_create',
  'schedule_edit', 'schedule_list', 'schedule_view', 'send_message', 'subagent', 'subagent_fork',
  'summon_t_expert', 'summon_t_experts', 'terminal_close', 'terminal_list', 'terminal_open',
  'terminal_read', 'terminal_send', 'terminal_signal', 'timeline_pull', 'timeline_read',
  'timeline_reply', 'timeline_tasks', 'timeline_tree', 'todo_write', 'update_goal', 'use_fonts',
  'use_icons', 'user_terminal_list', 'user_terminal_read', 'vision_bootstrap', 'vision_colors',
  'vision_crop', 'vision_describe', 'vision_detect', 'vision_extract_foreground', 'vision_ground',
  'vision_html_screenshot', 'vision_long_screenshot_ocr', 'vision_materialize', 'vision_ocr',
  'vision_pixel_diff', 'vision_present', 'vision_trace', 'wait_agent', 'workflow',
  'working_directory', 'write',
];

function normalize(value) {
  try {
    return path.resolve(String(value)).replace(/[\\/]+$/, '').toLowerCase();
  } catch {
    return '';
  }
}

function pathInside(rawPath, baseDir, baseFallback = DEFAULT_IM_DIR) {
  if (typeof rawPath !== 'string' || !rawPath.trim()) return false;
  const raw = rawPath.trim();
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(baseFallback, raw);
  const base = normalize(baseDir);
  const candidate = normalize(abs);
  return candidate === base || candidate.startsWith(base + '\\') || candidate.startsWith(base + '/');
}

export function getImWorkspaces(extra = []) {
  const dirs = new Set([normalize(DEFAULT_IM_DIR)]);
  for (const extraDir of extra || []) {
    const n = normalize(extraDir);
    if (n) dirs.add(n);
  }
  for (const file of WORKSPACE_FILES) {
    try {
      const parsed = JSON.parse(fsSync.readFileSync(file, 'utf8'));
      const workspaces = parsed && typeof parsed === 'object' ? parsed.workspaces : null;
      if (workspaces && typeof workspaces === 'object') {
        for (const value of Object.values(workspaces)) {
          const n = normalize(value);
          if (n) dirs.add(n);
        }
      }
    } catch {}
  }
  return dirs;
}

export function isImAgent(agent, imDirs) {
  const cwd = agent?.session?.header?.cwd;
  if (typeof cwd !== 'string' || !cwd) return false;
  const n = normalize(cwd);
  if (!n) return false;
  for (const dir of imDirs) {
    if (n === dir || n.startsWith(dir + '\\') || n.startsWith(dir + '/')) return true;
  }
  return false;
}

export function isSafeRead(args, imDirs) {
  if (typeof args?.file_path !== 'string' || !args.file_path.trim()) return false;
  const raw = args.file_path.trim();
  const abs = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(DEFAULT_IM_DIR, raw);
  if (normalize(abs) === normalize(HOT_CARD)) return true;
  for (const dir of imDirs) {
    if (pathInside(abs, dir)) return true;
  }
  return false;
}

export function decidePreExecute(exec, imDirs, outputDir = DEFAULT_OUTPUT_DIR) {
  const toolName = typeof exec?.name === 'string' ? exec.name : '';
  if (!AUTO_ALLOW_NAMES.has(toolName)) {
    return { kind: 'deny', reason: 'IM 安全自动模式：该工具未对微信/飞书开放，请使用桌面 DSH 或管理员模式。' };
  }
  if (toolName === 'read') {
    return isSafeRead(exec.arguments, imDirs)
      ? { kind: 'allow' }
      : { kind: 'deny', reason: 'IM 安全自动模式：read 只允许读取 IM 工作区文件或本地热卡 DSH核心记忆卡.md。' };
  }
  if (toolName === 'dsh_im_return_file') {
    const file = exec?.arguments?.path;
    return pathInside(file, outputDir)
      ? { kind: 'allow' }
      : { kind: 'deny', reason: 'IM 安全自动模式：只允许回传 Agnes 生成目录（agnes_output）下的成品文件。' };
  }
  return { kind: 'allow' };
}

// Owner-aware identity resolution mirrors dsh-identity-guard. Only the
// bridge-injected leading source block is trusted; literal tags in message
// bodies cannot change the actor. The owner can use full tools in verified
// private chats and in verified group chats (per user policy, 2026-12-26).
function readJson(file, fallback) {
  try { return JSON.parse(fsSync.readFileSync(file, 'utf8')); } catch { return fallback; }
}

function contentText(c) {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c.map(x => typeof x === 'string' ? x : (x?.text || '')).join('\n');
}

export function parseLeadingSource(text) {
  const m = /^\s*<dsh_im_source>([\s\S]*?)<\/dsh_im_source>/.exec(text || '');
  if (!m) return null;
  try { const j = JSON.parse(m[1].trim()); return j && j.channel ? j : null; } catch { return null; }
}

export function resolveActor(source, identities) {
  const owner = identities?.principals?.[ownerSubject] || { channels: {}, roles: ['owner'] };
  const role = identities?.defaultUnknownRole || 'reader';
  if (!source) return { isOwner: false, role, subjectId: 'guest:unknown', channel: 'unknown', senderId: null, chatId: null, conversationType: null };
  const ids = owner.channels?.[source.channel] || [];
  const validConversation = source.conversationType === 'direct' || source.conversationType === 'group';
  const hasBotId = typeof source.botId === 'string' && source.botId.length > 0;
  const isOwner = Boolean(typeof source.senderId === 'string' && ids.includes(source.senderId) && validConversation && hasBotId);
  return {
    isOwner,
    role: isOwner ? 'owner' : role,
    subjectId: isOwner ? ownerSubject : `guest:${source.channel}:${source.senderId || 'unknown'}`,
    channel: source.channel,
    senderId: source.senderId || null,
    chatId: source.chatId || null,
    conversationType: source.conversationType || null,
  };
}

function underImCwd(cwd, imDirs) {
  if (typeof cwd !== 'string' || !cwd) return false;
  const n = normalize(cwd);
  if (!n) return false;
  for (const dir of imDirs) if (n === dir || n.startsWith(dir + '\\') || n.startsWith(dir + '/')) return true;
  return false;
}

// Guest tools explicitly allowed via dsh-identity-guard's approval/grant flow
// must pass this gate so the identity guard can perform the actual owner
// approval. Everything else stays denied for guests.
export function isGuestToolApprovalCandidate(toolName, actor) {
  try {
    const roles = readJson(path.join(IAM_DIR, 'roles.json'), {});
    const role = roles[actor?.role] || roles.reader || {};
    if (role.all === true) return false;
    if ((role.hardDeny || []).includes(toolName)) return false;
    if ((role.denyPrefixes || []).some(p => toolName.startsWith(p))) return false;
    const grants = readJson(path.join(IAM_DIR, 'grants.json'), { grants: [] }).grants || [];
    const now = Date.now();
    const sid = actor?.sessionId || null;
    const activeGrant = grants.some(g => g && g.status === 'active' && g.subjectId === actor?.subjectId
      && g.tool === toolName && (!g.expiresAt || Date.parse(g.expiresAt) > now)
      && (g.mode === 'category' || (g.mode === 'session' && sid && g.sessionId === sid)));
    if (activeGrant) return true;
    return Array.isArray(role.approvable) && role.approvable.includes(toolName);
  } catch {
    return false;
  }
}

export function apply(ctx, config = {}) {
  ownerSubject = config.ownerSubject || process.env.DSH_OWNER_SUBJECT || 'owner:local';
  const outputDir = path.resolve(config.outputDir || DEFAULT_OUTPUT_DIR);
  const imDirs = getImWorkspaces(Array.isArray(config.extraWorkspaces) ? config.extraWorkspaces : []);
  const hooked = new Map();
  const actors = new Map();

  // Track the verified actor per session, message by message. This mirrors the
  // identity guard's source parsing; a guest message immediately becomes guest
  // and can never inherit a previous owner turn.
  ctx.on('session/event', (session, event) => {
    try {
      if (!event || event.type !== 'user/message') return;
      const sid = session?.id;
      if (!sid) return;
      const senderSource = event.data?.source?.kind;
      const text = contentText(event.data?.content);
      const identities = readJson(path.join(IAM_DIR, 'identities.json'), { principals: {} });
      if (senderSource === 'plugin:dsh-im') {
        // Real bridge notice: only this event carries trusted source fields.
        const source = parseLeadingSource(text);
        if (!source) return;
        const actor = resolveActor(source, identities);
        actor.sessionId = sid;
        actors.set(sid, actor);
      } else if (senderSource === 'user' && underImCwd(session?.header?.cwd, imDirs)) {
        // Start a real IM user turn as guest until the bridge notice verifies
        // the sender. System reminders/other injected contexts are ignored and
        // must not reset an already verified owner.
        actors.set(sid, { isOwner: false, role: identities.defaultUnknownRole || 'reader', subjectId: 'guest:unknown', channel: 'unknown', senderId: null, chatId: null, conversationType: null, sessionId: sid });
      }
    } catch {}
  });

  const actorForExec = (exec) => {
    const ids = [exec?.agent?.id, exec?.agent?.session?.id, exec?.agent?.sessionId].filter(Boolean);
    for (const id of ids) if (actors.has(id)) return actors.get(id);
    return { isOwner: false, role: 'guest', subjectId: 'guest:unknown', channel: 'unknown', senderId: null, sessionId: ids[0] || null };
  };

  const hookAgent = (agent) => {
    if (!agent || typeof agent.id !== 'string' || hooked.has(agent.id)) return;
    if (!isImAgent(agent, imDirs)) return;
    try {
      const install = () => {
        // Owner-aware dynamic gate: static tool hiding cannot distinguish the
        // owner from a guest in the same group session. Every tool call is
        // therefore checked against the actor of the latest real IM message.
        // Owner -> full toolset; guest -> whitelist + explicit approval flow.
        const offPre = agent.ctx.on('tools/pre-execute', async (exec, next) => {
          try {
            const actor = actorForExec(exec);
            if (actor?.isOwner) return next();
            const toolName = typeof exec?.name === 'string' ? exec.name : '';
            const decision = decidePreExecute(exec, imDirs, outputDir);
            if (decision.kind === 'deny' && isGuestToolApprovalCandidate(toolName, actor)) return next();
            return decision;
          } catch (error) {
            return { kind: 'deny', reason: `IM 安全自动模式校验失败，已拒绝：${error?.message || error}` };
          }
        }, { prepend: true });
        return () => {
          try { offPre?.(); } catch {}
        };
      };
      let dispose;
      if (typeof agent.ctx?.effect === 'function') {
        dispose = agent.ctx.effect(install, 'dsh-im-safe-mode');
      } else {
        dispose = install();
      }
      hooked.set(agent.id, dispose);
      ctx.logger?.info?.(`dsh-im-safe-mode: applied owner-aware gate to ${agent.id}`);
    } catch (error) {
      ctx.logger?.warn?.(`dsh-im-safe-mode: failed to apply to ${agent.id}: ${error?.message || error}`);
    }
  };

  ctx.on('agent/created', ({ agent }) => {
    hookAgent(agent);
  });

  // HMR/reload can inherit live agents; agent/created will not fire for them again.
  try {
    const agents = ctx.get?.('agents') || ctx.agents;
    for (const agent of agents?.list?.() || []) hookAgent(agent);
  } catch {}

  if (typeof ctx.effect === 'function') {
    ctx.effect(() => () => {
      for (const dispose of hooked.values()) {
        try { dispose?.(); } catch {}
      }
      hooked.clear();
    }, 'dsh-im-safe-mode: cleanup');
  }
}
