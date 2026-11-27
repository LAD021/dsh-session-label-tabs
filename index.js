import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync, watchFile, unwatchFile } from 'node:fs';
import { openStore, invalid, isUserPrompt, arrangePins } from './lib/store.js';
import { catalog } from './lib/sessions.js';

export const name = 'session-labels';
export const ROUTE = '/youxia-session-labels/api';
/**
 * 标签外观的配置文件（与 labels.sqlite 同目录）。
 * AI 或任何脚本改这个文件，插件会在 1.5 秒内把排序、颜色、图标应用上去；
 * 文件内容指纹会被记进库，所以手动在界面里改过的样式不会被反复覆盖。
 */
export const CONFIG_NAME = 'labels.config.json';
/**
 * 本地脚本通道。`~/.dsh/session-labels/local.token` 里放一串随机令牌（0600），
 * 本机回环请求带上 `X-DSH-Local-Token` 头就算已授权，供 AI / 脚本打标签。
 * 令牌文件缺省自动生成；删掉它即关闭这条通道。
 */
export const LOCAL_TOKEN_NAME = 'local.token';
export function localTokenPath(home) { return join(home, 'session-labels', LOCAL_TOKEN_NAME); }
/** 网页地址的落盘文件名（同目录）：dsh 每次启动端口都变，插件外的脚本靠它找服务。 */
export function endpointPath(home, profile) { return join(home, 'session-labels', `web-${profile}.json`); }
export function ensureLocalToken(file) {
  try {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch { /* 没有就生成 */ }
  const token = randomBytes(24).toString('hex');
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, token + '\n', { mode: 0o600 });
  return token;
}
/**
 * 把网页地址写进 endpointPath 指的文件：{ url, profile, pid, at }。
 * 监听端口就绪前不写，就绪后每 500ms 看一次。写失败只告警——这是给脚本用的旁路，不能拖垮宿主。
 * @returns 撤销函数：停轮询并删掉文件
 */
export function publishEndpoint(webServer, file, profile) {
  let timer;
  const stop = () => { clearInterval(timer); try { rmSync(file, { force: true }); } catch { /* 删不掉就留着；脚本读到连不上的地址会跳过 */ } };
  const tick = () => {
    if (!webServer.port) return false;
    clearInterval(timer); timer = undefined;
    try { writeFileSync(file, JSON.stringify({ url: webServer.getOrigin(), profile, pid: process.pid, at: Date.now() }) + '\n'); }
    catch (error) { console.warn('[session-label-tabs] 网页地址落盘失败，脚本通道要手动指定地址：' + error.message); }
    return true;
  };
  if (!tick()) timer = setInterval(tick, 500);
  timer?.unref?.();
  return stop;
}
function localAuthorized(req) {
  const socket = req.socket ?? req.connection;
  const remote = String(socket?.remoteAddress ?? '');
  if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') return false;
  const given = String(req.headers?.['x-dsh-local-token'] ?? '');
  if (!given) return false;
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  let expected;
  try { expected = readFileSync(localTokenPath(home), 'utf8').trim(); } catch { return false; }
  if (expected.length < 32) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
export function authorize(ctx, req) {
  if (localAuthorized(req)) return;
  const connection = ctx.get('connection');
  if (!connection?.admit) throw invalid('认证服务不可用', 503);
  const admission = connection.admit(req);
  if (!admission || 'rejection' in admission || admission.peer?.principal?.kind !== 'owner') throw invalid('仅限已认证的 owner', 403);
}
async function body(req) {
  if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw invalid('只接受 application/json', 415);
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 16384) throw invalid('请求体过大', 413);
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw invalid('JSON 格式错误'); }
}
/**
 * 会话级操作：改标题、归档/取消归档。都不归标签库管，转给 Host 自己的服务。
 * 缺服务时明确报错，不静默当成标签操作。
 * @returns 已处理时返回结果对象，不是会话操作时返回 undefined。
 */
export async function sessionOp(ctx, command, store) {
  if (!command || typeof command !== 'object') return undefined;
  if (command.op === 'arrangePins') {
    const controller = ctx.get('workspaceController');
    const registry = ctx.get('workspaceRegistry');
    if (!controller || !registry) throw invalid('宿主的工作区服务不可用，无法重排置顶', 503);
    if (!Array.isArray(command.order) || !command.order.every(id => typeof id === 'string')) throw invalid('order 须为会话 id 数组');
    await arrangePins(controller, registry.pinnedSessionIds, command.order);
    return { ok: true, pinned: registry.pinnedSessionIds };
  }
  const sessionId = command.sessionId;
  if (typeof sessionId !== 'string' || !sessionId) return undefined;
  if (command.op === 'title') {
    if (typeof command.title !== 'string') throw invalid('title 须为字符串');
    const controller = ctx.get('sessionController');
    if (!controller?.rename) throw invalid('宿主的会话服务不可用，无法改标题', 503);
    const result = await controller.rename({ sessionId, title: command.title });
    return { ok: true, sessionId, title: result.title };
  }
  if (command.op === 'archive') {
    if (typeof command.archived !== 'boolean') throw invalid('archived 须为布尔值');
    const controller = ctx.get('workspaceController');
    if (!controller) throw invalid('宿主的工作区服务不可用，无法归档', 503);
    const result = command.archived
      ? await controller.archiveSession({ sessionId })
      : await controller.unarchiveSession({ sessionId });
    return { ok: true, sessionId, archived: command.archived, archivedSessionIds: result?.archivedSessionIds };
  }
  return undefined;
}
const SESSION_OPS = new Set(['title', 'archive', 'arrangePins']);
export function handler(ctx, store) {
  return async (req, res) => {
    let status = 200, payload, extra;
    try {
      authorize(ctx, req);
      const command = req.method === 'POST' ? await body(req) : undefined;
      if (req.method === 'GET') payload = store.sweep();
      else if (req.method === 'POST' && SESSION_OPS.has(command?.op)) extra = await sessionOp(ctx, command, store);
      else if (req.method === 'POST') payload = store.mutate(command);
      else throw invalid('不支持此请求方法', 405);
      if (extra) payload = { ...store.sweep(), ...extra };
      if (payload && !payload.error) {
        payload.sessions = catalog(process.env.DSH_HOME || join(homedir(), '.dsh'));
        // 目标状态：目标在转圈的会话算「正在跑」，排序时沉到后面。
        payload.goals = payload.sessions.goals || {};
      }
    } catch (error) {
      status = error.status ?? 500;
      payload = { error: status === 500 ? '操作失败，原数据未被覆盖。请检查磁盘与 Host 日志。' : error.message };
      if (status === 500) console.error('[dsh-session-labels]', error);
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(payload));
  };
}

/**
 * 首次运行：把包里的 labels.config.default.json 复制成用户配置。
 * 包里那份是"默认配置"，随仓库一起发布；用户可以随便改自己那份。
 */
function seedConfig(store, file) {
  const fallback = () => {
    const state = store.snapshot();
    const style = {};
    for (const tag of state.tags) style[tag.name] = { color: tag.color, icon: tag.icon ?? '' };
    return { order: state.tags.map(tag => tag.name), style, appearance: state.appearance };
  };
  let config;
  try {
    config = JSON.parse(readFileSync(new URL('./labels.config.default.json', import.meta.url), 'utf8'));
  } catch (error) {
    console.warn('[session-label-tabs] 读不到默认配置，改用当前状态生成：' + error.message);
    config = fallback();
  }
  try { writeFileSync(file, JSON.stringify(config, null, 2) + '\n', 'utf8'); }
  catch (error) { console.warn('[session-label-tabs] 无法写入种子配置：' + error.message); }
}

/**
 * 把配置文件应用到库里。返回是否真的改了东西。
 * @returns {boolean}
 */
export function applyConfig(store, file) {
  let raw;
  try { raw = readFileSync(file, 'utf8'); } catch { return false; }
  let config;
  try { config = JSON.parse(raw); }
  catch (error) { console.warn('[session-label-tabs] labels.config.json 解析失败：' + error.message); return false; }
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false;
  const hash = createHash('sha1').update(raw).digest('hex');
  if (store.snapshot().config?.hash === hash) return false;
  const byName = new Map(store.snapshot().tags.map(tag => [tag.name.toLocaleLowerCase(), tag]));
  const style = config.style && typeof config.style === 'object' ? config.style : {};
  for (const [label, spec] of Object.entries(style)) {
    const tag = byName.get(String(label).toLocaleLowerCase());
    if (!tag || !spec || typeof spec !== 'object') continue;
    // 颜色和图标分开写：坏颜色不该把图标一起拖下水。
    if (typeof spec.color === 'string') {
      try { store.mutate({ op: 'style', id: tag.id, color: spec.color }); }
      catch (error) { console.warn('[session-label-tabs] 配置颜色被拒绝（' + label + '）：' + error.message); }
    }
    if (spec.icon !== undefined) {
      try { store.mutate({ op: 'style', id: tag.id, icon: spec.icon }); }
      catch (error) { console.warn('[session-label-tabs] 配置图标被拒绝（' + label + '）：' + error.message); }
    }
  }
  if (Array.isArray(config.order) && config.order.length) {
    const known = new Set(store.snapshot().tags.map(tag => tag.id));
    const ids = config.order
      .map(label => byName.get(String(label).toLocaleLowerCase())?.id)
      .filter(id => id && known.has(id));
    if (ids.length) {
      try { store.mutate({ op: 'reorder', ids }); }
      catch (error) { console.warn('[session-label-tabs] 配置排序被拒绝：' + error.message); }
    }
  }
  if (config.appearance === 'tint' || config.appearance === 'marks') {
    try { store.mutate({ op: 'appearance', value: config.appearance }); }
    catch (error) { console.warn('[session-label-tabs] 配置显示方式被拒绝：' + error.message); }
  }
  try { store.mutate({ op: 'config', hash }); } catch { /* 指纹写不进去只影响去重 */ }
  return true;
}

export function apply(ctx) {
  ctx.inject(['webServer', 'connection'], scoped => {
    scoped.effect(() => {
      const home = process.env.DSH_HOME || join(homedir(), '.dsh');
      const dir = join(home, 'session-labels');
      const file = join(dir, CONFIG_NAME);
      try { ensureLocalToken(localTokenPath(home)); }
      catch (error) { console.warn('[session-label-tabs] 本地令牌写入失败，脚本通道不可用：' + error.message); }
      const store = openStore(join(dir, 'labels.sqlite'));
      if (!(() => { try { readFileSync(file, 'utf8'); return true; } catch { return false; } })()) seedConfig(store, file);
      try { applyConfig(store, file); } catch (error) { console.warn('[session-label-tabs] 配置应用失败：' + error.message); }
      watchFile(file, { interval: 1500 }, () => {
        try { applyConfig(store, file); } catch (error) { console.warn('[session-label-tabs] 配置应用失败：' + error.message); }
      });
      const stop = scoped.webServer.register({ kind: 'exact', path: ROUTE, handler: handler(scoped, store) });
      const profile = scoped.get?.('profileContext')?.name || process.env.DSH_PROFILE || 'default';
      const stopEndpoint = publishEndpoint(scoped.webServer, endpointPath(home, profile), profile);
      // 一旦用户在被压制的会话里说话，就解除它的压制。
      const offPrompt = scoped.on('session/event', (session, event) => {
        const id = session?.id ?? session?.header?.id;
        if (id && isUserPrompt(event) && store.snapshot().snoozes?.[id] !== undefined) {
          store.mutate({ op: 'unsnooze', sessionId: id, responded: true });
        }
      }, { global: true });
      return () => { if (typeof offPrompt === 'function') offPrompt(); stop(); stopEndpoint(); unwatchFile(file); store.close(); };
    });
  });
}