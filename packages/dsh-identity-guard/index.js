import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';

export const name = 'dsh-identity-guard';
export const inject = ['tools'];
const HOME = os.homedir();
const IAM = path.join(HOME, '.dsh', 'security', 'iam');
const IM_ROOT = path.join(HOME, '.dsh', 'im').toLowerCase();
const KB_TOOLS = new Set(['weknora_search', 'weknora_read_document', 'weknora_ask']);
const APPROVAL_TIMEOUT_MS = Number(process.env.DSH_IDENTITY_APPROVAL_TIMEOUT_MS) > 0 ? Number(process.env.DSH_IDENTITY_APPROVAL_TIMEOUT_MS) : 120000;
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Configure to match the owner principal key in ~/.dsh/security/iam/identities.json
let ownerSubject = process.env.DSH_OWNER_SUBJECT || 'owner:local';
function readJson(file, fallback) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; } }
function writeJson(file, value) { const tmp = file + '.' + process.pid + '.tmp'; fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8'); fs.renameSync(tmp, file); }
function contentText(c) { if (typeof c === 'string') return c; if (!Array.isArray(c)) return ''; return c.map(x => typeof x === 'string' ? x : (x?.text || '')).join('\n'); }
function underIm(cwd) {
  try {
    const p = path.resolve(cwd || '').toLowerCase();
    const root = IM_ROOT.toLowerCase();
    return p === root || p.startsWith(root + path.sep) || p.includes(path.sep + '.dsh' + path.sep + 'im' + path.sep);
  } catch { return false; }
}
// Only the bridge-injected prefix is trusted. A literal tag typed later in the
// user's message must never change the actor (prompt/tag spoofing defense).
export function parseSource(text) {
  const m = /^\s*<dsh_im_source>([\s\S]*?)<\/dsh_im_source>/.exec(text || '');
  if (!m) return null;
  try { const j = JSON.parse(m[1].trim()); return j && j.channel ? j : null; } catch { return null; }
}
// The owner may use full tools from a verified private chat OR from a group
// chat (per user policy). A guest is identified by senderId regardless of how
// convincing their nickname/profile looks. Requiring a bridge-injected botId
// and conversationType prevents ordinary chat text from becoming an owner.
export function actorFor(source, identities) {
  const owner = identities.principals?.[ownerSubject] || { channels: {}, roles: ['owner'] };
  if (!source) return { subjectId: 'guest:unknown', role: identities.defaultUnknownRole || 'reader', external: true, channel: 'unknown', senderId: null, chatId: null, conversationType: null };
  const channels = owner.channels || {};
  const ids = channels[source.channel] || [];
  const validConversation = source.conversationType === 'direct' || source.conversationType === 'group';
  const hasBotId = typeof source.botId === 'string' && source.botId.length > 0;
  const isOwner = Boolean(typeof source.senderId === 'string' && ids.includes(source.senderId) && validConversation && hasBotId);
  return isOwner
    ? { subjectId: ownerSubject, role: 'owner', external: false, channel: source.channel, senderId: source.senderId, chatId: source.chatId || null, conversationType: source.conversationType || null }
    : { subjectId: `guest:${source.channel}:${source.senderId || 'unknown'}`, role: identities.defaultUnknownRole || 'reader', external: true, channel: source.channel, senderId: source.senderId || null, chatId: source.chatId || null, conversationType: source.conversationType || null };
}
function privateKbViolation(tool, args, role) {
  if (!KB_TOOLS.has(tool) || !Array.isArray(role.privateKbIds) || !role.privateKbIds.length) return null;
  const ids = Array.isArray(args?.knowledge_base_ids) ? args.knowledge_base_ids : [];
  if (ids.some(id => role.privateKbIds.includes(id))) return '私人记忆/档案库只允许主人访问';
  if ((tool === 'weknora_search' || tool === 'weknora_ask') && ids.length === 0) return '访客检索必须明确限定在公开业务知识库';
  if (tool === 'weknora_read_document') return '访客读取指定文档需要主人审批';
  return null;
}
function summarizeArgs(args) { try { return JSON.stringify(args || {}).slice(0, 260); } catch { return ''; } }
function waitJson(file, ms = 400) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

export function apply(ctx, config = {}) {
  ownerSubject = config.ownerSubject || process.env.DSH_OWNER_SUBJECT || 'owner:local';
  const iamDir = config.iamDir || IAM;
  const actors = new Map();
  ctx.on('session/event', (session, event) => {
    if (!event || event.type !== 'user/message') return;
    const sid = session?.id; if (!sid) return;
    const senderSource = event.data?.source?.kind;
    // DSH-IM sends the real user message (source.kind=user) first, followed by
    // a separate bridge notice (source.kind=plugin:dsh-im) carrying the trusted
    // <dsh_im_source> prefix. System reminders and other injected contexts are
    // also user/message events; they must never reset the actor.
    if (senderSource === 'plugin:dsh-im') {
      const source = parseSource(contentText(event.data?.content));
      if (!source) return;
      const identities = readJson(path.join(iamDir, 'identities.json'), { principals: {} });
      actors.set(sid, actorFor(source, identities));
      return;
    }
    if (senderSource !== 'user') return;
    const identities = readJson(path.join(iamDir, 'identities.json'), { principals: {} });
    // A new real user message always starts as guest for IM until the bridge
    // notice verifies the sender; desktop user messages remain the desktop owner.
    const actor = underIm(session?.header?.cwd)
      ? { subjectId: 'guest:unknown', role: identities.defaultUnknownRole || 'reader', external: true, channel: 'unknown' }
      : { subjectId: ownerSubject, role: 'owner', external: false, channel: 'desktop' };
    actors.set(sid, actor);
  });
  const hooked = new Map();
  const onPre = async (exec, next) => {
    try {
      const tool = exec?.name || '';
      const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
      const candidateIds = [exec?.agent?.id, exec?.agent?.session?.id, exec?.agent?.sessionId].filter(Boolean);
      const sid = candidateIds[0] || null;
      const cwd = exec?.agent?.session?.header?.cwd || exec?.agent?.session?.cwd || exec?.agent?.cwd || process.cwd();
      const identities = readJson(path.join(iamDir, 'identities.json'), { principals: {} });
      let actor = null;
      for (const candidateId of candidateIds) {
        if (actors.has(candidateId)) { actor = actors.get(candidateId); break; }
      }
      if (!actor) actor = underIm(cwd) ? { subjectId: 'guest:unknown', role: identities.defaultUnknownRole || 'reader', external: true, channel: 'unknown' } : { subjectId: ownerSubject, role: 'owner', external: false, channel: 'desktop' };
      if (actor.role === 'owner' || identities.principals?.[actor.subjectId]?.roles?.includes('owner')) return next();
      const roles = readJson(path.join(iamDir, 'roles.json'), {});
      const role = roles[actor.role] || roles.reader || { allow: [], hardDeny: [], denyPrefixes: [], approvable: [] };
      const kbErr = privateKbViolation(tool, args, role);
      if (kbErr) return { kind: 'deny', reason: `身份权限中心：${kbErr}（身份 ${actor.subjectId}）` };
      const hardDenied = (role.hardDeny || []).includes(tool) || (role.denyPrefixes || []).some(p => tool.startsWith(p));
      if (hardDenied) return { kind: 'deny', reason: `身份权限中心：${tool} 仅主人可用（身份 ${actor.subjectId}，角色 ${actor.role}）` };
      const allowed = role.all === true || (Array.isArray(role.allow) && role.allow.includes(tool));
      // Check reusable session/category grants.
      const grantData = readJson(path.join(iamDir, 'grants.json'), { grants: [] });
      const now = Date.now();
      const grant = (grantData.grants || []).find(g => g.status === 'active' && g.subjectId === actor.subjectId && g.tool === tool && (!g.expiresAt || Date.parse(g.expiresAt) > now) && (g.mode === 'category' || g.mode === 'session' && g.sessionId === sid));
      if (allowed || grant) return next();
      if (role.approvable && !role.approvable.includes(tool) && !['generate', 'write', 'execute'].includes(tool)) {
        // Unknown non-allowlisted tools still go to approval only if listed in approvable; otherwise deny.
        return { kind: 'deny', reason: `身份权限中心：角色 ${actor.role} 不允许 ${tool}（身份 ${actor.subjectId}）。如需使用，请主人先到权限中心分配更高角色。` };
      }
      if (!(role.approvable || []).includes(tool) && !allowed) return { kind: 'deny', reason: `身份权限中心：角色 ${actor.role} 不允许 ${tool}` };
      // Create an approval request and wait.
      const approvals = readJson(path.join(iamDir, 'approvals.json'), { requests: [] });
      approvals.requests ||= [];
      const code = String(crypto.randomInt(100000, 1000000));
      const requestId = 'ap-' + Date.now().toString(36) + '-' + crypto.randomBytes(2).toString('hex');
      const req = { requestId, code, subjectId: actor.subjectId, actorId: sid, sessionId: sid, channel: actor.channel, senderId: actor.senderId || null, chatId: actor.chatId || null, tool, argsSummary: summarizeArgs(args), risk: tool === 'pwsh' ? 'execute' : 'elevated', status: 'pending', createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + APPROVAL_TIMEOUT_MS).toISOString(), decidedBy: null, mode: 'once' };
      approvals.requests.push(req);
      writeJson(path.join(iamDir, 'approvals.json'), approvals);
      const deadline = Date.now() + APPROVAL_TIMEOUT_MS;
      while (Date.now() < deadline) {
        await sleep(1000);
        const fresh = readJson(path.join(iamDir, 'approvals.json'), { requests: [] });
        const cur = (fresh.requests || []).find(r => r.requestId === requestId);
        if (!cur) return { kind: 'deny', reason: '身份权限中心：审批请求被取消' };
        if (cur.status === 'approved') {
          const gdata = readJson(path.join(iamDir, 'grants.json'), { grants: [] });
          gdata.grants ||= [];
          if (cur.mode !== 'once') gdata.grants.push({ grantId: 'gr-' + Date.now().toString(36), subjectId: actor.subjectId, tool, mode: cur.mode, sessionId: cur.sessionId, expiresAt: cur.expiresAt, approvedBy: cur.decidedBy || ownerSubject, status: 'active', createdAt: new Date().toISOString() });
          writeJson(path.join(iamDir, 'grants.json'), gdata);
          return next();
        }
        if (cur.status === 'rejected') return { kind: 'deny', reason: `身份权限中心：主人拒绝了 ${tool} 的申请（身份 ${actor.subjectId}）` };
        if (cur.status === 'expired') return { kind: 'deny', reason: `身份权限中心：主人审批超时（申请码 ${code}）：${tool} 未获批准、未执行（未生成/未回传）；请主人批准后重试。` };
      }
      const fresh = readJson(path.join(iamDir, 'approvals.json'), { requests: [] });
      const cur = (fresh.requests || []).find(r => r.requestId === requestId);
      if (cur && cur.status === 'pending') { cur.status = 'expired'; cur.decidedAt = new Date().toISOString(); writeJson(path.join(iamDir, 'approvals.json'), fresh); }
      return { kind: 'deny', reason: `身份权限中心：主人审批超时（申请码 ${code}）：${tool} 未获批准、未执行（未生成/未回传）；请主人批准后重试。` };
    } catch (e) {
      ctx.logger?.warn?.(`dsh-identity-guard error: ${e?.message || e}`);
      return { kind: 'deny', reason: `身份权限检查失败，已拒绝：${e?.message || e}` };
    }
  };
  const hookAgent = (agent) => {
    if (!agent || typeof agent.id !== 'string' || hooked.has(agent.id)) return;
    hooked.set(agent.id, true);
    const install = () => { const off = agent.ctx.on('tools/pre-execute', onPre, { prepend: true }); return () => { try { off?.(); } catch {} hooked.delete(agent.id); }; };
    if (typeof agent.ctx?.effect === 'function') agent.ctx.effect(install, 'dsh-identity-guard'); else install();
  };
  ctx.on('agent/created', ({ agent }) => hookAgent(agent));
  try { const agents = ctx.get?.('agents') || ctx.agents; for (const agent of agents?.list?.() || []) hookAgent(agent); } catch {}
}
