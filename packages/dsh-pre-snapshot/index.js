import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

export const name = 'dsh-pre-snapshot';
export const inject = ['tools'];

const HOME = os.homedir();
const PROFILE = path.join(HOME, '.dsh', 'profiles', 'desktop');
const DEFAULT_VAULT = process.env.DSH_AUDIT_VAULT || path.join(HOME, '.dsh', 'audit-vault');
const PROFILE_FILES = ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', 'cordis.patch.yml'];
const EXCLUDES = ['.git', 'node_modules/', '.venv/', '.runtime/', '__pycache__/', '.next/', 'dist/', 'build/', 'out/', 'outputs/', 'target/', '*.exe', '*.dll', '*.so', '*.pyc', '*.pyo', '*.mp4', '*.mov', '*.wav', '*.onnx', '*.ckpt', '*.safetensors'];
const SNAP_TOOLS = new Set(['write', 'edit', 'apply_patch', 'pwsh', 'terminal_send', 'cua_run_code']);
const DB_WRITE_RE = /\b(insert|update|delete|alter|drop|create|truncate|grant|revoke|copy|vacuum|reindex|comment)\b/i;

function sha256(v) { return crypto.createHash('sha256').update(v).digest('hex'); }
function now() { return new Date().toISOString(); }
function newId(prefix) { return prefix + '-' + Date.now().toString(36) + '-' + crypto.randomBytes(3).toString('hex'); }
function writeJsonAtomic(file, obj) { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.' + process.pid + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(obj, null, 2)); fs.renameSync(tmp, file); }
function appendLine(file, obj) { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(obj) + '\n', 'utf8'); }
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: opts.timeoutMs || 30000, maxBuffer: 32 * 1024 * 1024, env: { ...process.env, ...(opts.env || {}) }, cwd: opts.cwd });
  return { ok: r.status === 0, code: r.status, stdout: r.stdout || '', stderr: r.stderr || '', error: r.error ? String(r.error.message || r.error) : '' };
}
function cwdOf(exec) { return exec?.agent?.session?.header?.cwd || null; }
function workspaceOf(exec) {
  const base = cwdOf(exec);
  const args = exec?.arguments && typeof exec.arguments === 'object' ? exec.arguments : {};
  // Prefer an explicit workdir (pwsh supports workdir: relative paths resolve against session workspace).
  const raw = args.workdir ?? args.work_dir ?? args.cwd ?? args.workingDirectory ?? args.working_directory;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const resolved = path.isAbsolute(raw) ? path.normalize(raw) : path.resolve(base || process.cwd(), raw);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) return resolved;
    } catch {}
  }
  return base;
}
function commandText(tool, args) {
  if (!args || typeof args !== 'object') return '';
  return [args.command, args.text, args.code, ...Object.values(args)].filter(v => typeof v === 'string').join('\n');
}
function isDbMutation(tool, args) {
  if (!['pwsh', 'terminal_send', 'cua_run_code'].includes(tool)) return false;
  const cmd = commandText(tool, args);
  if (!/weknora|psql|postgres|pg_dump/i.test(cmd)) return false;
  if (/\bpsql\b/i.test(cmd) && DB_WRITE_RE.test(cmd)) return true;
  if (/WeKnora-postgres/i.test(cmd) && DB_WRITE_RE.test(cmd)) return true;
  if (/(?:WeKnora|weknora)/i.test(cmd) && /(?:import|sync|update|delete|drop|insert|replace|write|upload|backfill|记忆)/i.test(cmd) && /\b(?:node|python|py|mjs|js|ps1|bat|script)\b/i.test(cmd)) return true;
  return false;
}
function isProfileChange(tool, args) {
  if (tool === 'plugin_manager') return true;
  if (tool === 'cua_run_code') return true;
  if (!['pwsh', 'terminal_send'].includes(tool)) return false;
  return /pnpm\s+(?:add|remove|install|update)|npm\s+(?:install|uninstall|i\b)|plugin_manager|profiles[\\\/]desktop|cordis\.patch\.yml|dsh-plugins|dsh-im-safe-mode|dsh-agnes-media|dsh-pre-snapshot|register-scheduledtask|unregister-scheduledtask/i.test(commandText(tool, args));
}

export function snapshotWorkspace(vault, cwd, meta = {}) {
  if (!cwd || !fs.existsSync(cwd)) return { ok: false, type: 'workspace', error: 'workspace cwd missing' };
  const wsHash = sha256(path.resolve(cwd).toLowerCase()).slice(0, 24);
  const snapDir = path.join(vault, 'snapshots', 'workspace', wsHash);
  const gitDir = path.join(snapDir, 'repo.git');
  fs.mkdirSync(gitDir, { recursive: true });
  if (!fs.existsSync(path.join(gitDir, 'HEAD'))) {
    const init = run('git', ['init', '--bare', '--quiet', gitDir], { timeoutMs: 15000 });
    if (!init.ok) return { ok: false, type: 'workspace', error: 'git init failed: ' + (init.stderr || init.error) };
    fs.mkdirSync(path.join(gitDir, 'info'), { recursive: true });
    fs.writeFileSync(path.join(gitDir, 'info', 'exclude'), EXCLUDES.join('\n') + '\n', 'utf8');
  }
  const id = newId('ws');
  const tempIndex = path.join(gitDir, 'index.' + process.pid + '.' + crypto.randomBytes(3).toString('hex'));
  const common = ['--git-dir', gitDir, '--work-tree', cwd];
  const env = { GIT_INDEX_FILE: tempIndex, GIT_AUTHOR_NAME: 'dsh-pre-snapshot', GIT_AUTHOR_EMAIL: 'dsh-pre-snapshot@local', GIT_COMMITTER_NAME: 'dsh-pre-snapshot', GIT_COMMITTER_EMAIL: 'dsh-pre-snapshot@local' };
  let add, tree, parent, commit;
  try {
    add = run('git', [...common, 'add', '-A'], { cwd, env, timeoutMs: 25000 });
    if (!add.ok) return { ok: false, type: 'workspace', error: 'git add failed: ' + (add.stderr || add.error) };
    const wt = run('git', [...common, 'write-tree'], { cwd, env, timeoutMs: 12000 });
    if (!wt.ok) return { ok: false, type: 'workspace', error: 'write-tree failed: ' + (wt.stderr || wt.error) };
    tree = wt.stdout.trim();
    const p = run('git', ['--git-dir', gitDir, 'rev-parse', '-q', '--verify', 'refs/heads/snapshots'], { timeoutMs: 8000 });
    parent = p.ok ? p.stdout.trim() : '';
    const args = ['--git-dir', gitDir, 'commit-tree', tree];
    if (parent) args.push('-p', parent);
    args.push('-m', `dsh pre-action snapshot ${id} ${meta.tool || ''} ${meta.callId || ''}`);
    const ct = run('git', args, { env, timeoutMs: 12000 });
    if (!ct.ok) return { ok: false, type: 'workspace', error: 'commit-tree failed: ' + (ct.stderr || ct.error) };
    commit = ct.stdout.trim();
    const up = run('git', ['--git-dir', gitDir, 'update-ref', 'refs/heads/snapshots', commit], { timeoutMs: 8000 });
    if (!up.ok) return { ok: false, type: 'workspace', error: 'update-ref failed: ' + (up.stderr || up.error) };
  } finally { try { fs.rmSync(tempIndex, { force: true }); } catch {} }
  const rec = { snapshotId: id, type: 'workspace', createdAt: now(), ...meta, workspace: cwd, gitDir, commit, tree, restoreHint: `git --git-dir="${gitDir}" --work-tree="${cwd}" checkout -f ${commit} -- .` };
  appendLine(path.join(vault, 'snapshots', 'manifest.jsonl'), rec);
  return { ok: true, snapshotId: id, type: 'workspace', commit, gitDir };
}
export function snapshotProfile(vault, meta = {}) {
  const id = newId('profile');
  const dir = path.join(vault, 'snapshots', 'profile', id);
  fs.mkdirSync(dir, { recursive: true });
  const files = [];
  for (const name of PROFILE_FILES) {
    const src = path.join(PROFILE, name);
    if (!fs.existsSync(src)) continue;
    fs.copyFileSync(src, path.join(dir, name));
    files.push({ name, sha256: sha256(fs.readFileSync(src)) });
  }
  const rec = { snapshotId: id, type: 'profile', createdAt: now(), ...meta, profileDir: PROFILE, dir, files };
  appendLine(path.join(vault, 'snapshots', 'manifest.jsonl'), rec);
  return { ok: true, snapshotId: id, type: 'profile', dir, files: files.length };
}
export function snapshotWeKnoraDb(vault, meta = {}) {
  const id = newId('wkdb');
  const dir = path.join(vault, 'snapshots', 'weknora');
  fs.mkdirSync(dir, { recursive: true });
  const dest = path.join(dir, id + '.dump');
  const tmp = '/tmp/' + id + '.dump';
  const dump = run('docker', ['exec', 'WeKnora-postgres', 'pg_dump', '-U', 'postgres', '-d', 'WeKnora', '-Fc', '-f', tmp], { timeoutMs: 90000 });
  if (!dump.ok) return { ok: false, type: 'weknora-db', error: 'pg_dump failed: ' + (dump.stderr || dump.error || dump.stdout).slice(0, 300) };
  const cp = run('docker', ['cp', 'WeKnora-postgres:' + tmp, dest], { timeoutMs: 60000 });
  run('docker', ['exec', 'WeKnora-postgres', 'rm', '-f', tmp], { timeoutMs: 15000 });
  if (!cp.ok || !fs.existsSync(dest) || fs.statSync(dest).size === 0) return { ok: false, type: 'weknora-db', error: 'docker cp failed: ' + (cp.stderr || cp.error) };
  const sha = sha256(fs.readFileSync(dest));
  const rec = { snapshotId: id, type: 'weknora-db', createdAt: now(), ...meta, file: dest, bytes: fs.statSync(dest).size, sha256: sha, restoreHint: `docker exec -i WeKnora-postgres pg_restore -U postgres -d WeKnora --clean --if-exists < "${dest}"（先备份当前库）` };
  appendLine(path.join(vault, 'snapshots', 'manifest.jsonl'), rec);
  try {
    const old = fs.readdirSync(dir).filter(n => /^wkdb-.*\.dump$/.test(n)).map(n => ({ n, m: fs.statSync(path.join(dir, n)).mtimeMs })).sort((a, b) => b.m - a.m).slice(5);
    for (const f of old) fs.rmSync(path.join(dir, f.n), { force: true });
  } catch {}
  return { ok: true, snapshotId: id, type: 'weknora-db', file: dest, bytes: fs.statSync(dest).size, sha256: sha };
}
function addByCall(vault, key, entries) {
  if (!entries.length) return;
  const file = path.join(vault, 'snapshots', 'by-call.json');
  let map = {};
  try { map = JSON.parse(fs.readFileSync(file, 'utf8')); } catch {}
  const existing = Array.isArray(map[key]) ? map[key] : [];
  map[key] = [...new Set([...existing, ...entries.map(e => e.snapshotId)])];
  writeJsonAtomic(file, map);
}
function execActor(exec) {
  return { sessionId: exec?.agent?.id || null, callId: exec?.callId || null };
}

export function apply(ctx, config = {}) {
  const vault = config.vaultDir || process.env.DSH_AUDIT_VAULT || DEFAULT_VAULT;
  const hooked = new Map();
  const log = (level, message) => { try { ctx.logger?.[level]?.(message); } catch {} };
  const onPreExecute = async (exec, next) => {
    try {
      const tool = exec?.name || '';
      const args = exec?.arguments || {};
      const meta = { tool, ...execActor(exec) };
      const snaps = [];
      let dbFailed = null;
      if (SNAP_TOOLS.has(tool)) {
        const cwd = workspaceOf(exec);
        try {
          const ws = snapshotWorkspace(vault, cwd, meta);
          if (ws.ok) snaps.push(ws); else log('warn', `dsh-pre-snapshot: workspace snapshot failed: ${ws.error}`);
        } catch (e) { log('warn', `dsh-pre-snapshot: workspace error: ${e?.message || e}`); }
      }
      if (isProfileChange(tool, args)) {
        try {
          const p = snapshotProfile(vault, meta);
          if (p.ok) snaps.push(p); else log('warn', `dsh-pre-snapshot: profile snapshot failed: ${p.error}`);
        } catch (e) { log('warn', `dsh-pre-snapshot: profile error: ${e?.message || e}`); }
      }
      if (isDbMutation(tool, args)) {
        try {
          const db = snapshotWeKnoraDb(vault, meta);
          if (db.ok) snaps.push(db); else dbFailed = db.error;
        } catch (e) { dbFailed = String(e?.message || e); }
        log('info', `dsh-pre-snapshot: DB mutation detected tool=${tool} callId=${exec?.callId || ''} ok=${!dbFailed}`);
      }
      const key = `${exec?.agent?.id || 'unknown'}|${exec?.callId || 'no-call'}`;
      addByCall(vault, key, snaps);
      if (snaps.length) log('info', `dsh-pre-snapshot: ${tool} ${exec?.callId || ''} -> ${snaps.map(s => s.snapshotId + ':' + s.type).join(', ')}`);
      if (dbFailed) return { kind: 'deny', reason: `高风险动作前 WeKnora 数据库快照失败，已拒绝执行：${dbFailed}` };
    } catch (e) {
      log('warn', `dsh-pre-snapshot: hook error (fail-open for non-DB tools): ${e?.message || e}`);
    }
    return next();
  };
  const hookAgent = (agent) => {
    if (!agent || typeof agent.id !== 'string' || hooked.has(agent.id)) return;
    hooked.set(agent.id, true);
    const install = () => {
      const offPre = agent.ctx.on('tools/pre-execute', onPreExecute, { prepend: true });
      return () => { try { offPre?.(); } catch {} hooked.delete(agent.id); };
    };
    if (typeof agent.ctx?.effect === 'function') agent.ctx.effect(install, 'dsh-pre-snapshot');
    else install();
  };
  ctx.on('agent/created', ({ agent }) => hookAgent(agent));
  // HMR/reload can inherit already-live agents; agent/created will not fire for them again.
  try {
    const agents = ctx.get?.('agents') || ctx.agents;
    for (const agent of agents?.list?.() || []) hookAgent(agent);
  } catch {}
}
