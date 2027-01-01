import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync, watchFile, unwatchFile } from 'node:fs';
import { openStore, invalid, isUserPrompt } from './lib/store.js';
import { cachedCatalog } from './lib/sessions.js';
import { folderHeldUntil, PROGRESS_SCOPES } from './lib/rank.js';
import { createLog, describeCommand } from './lib/log.js';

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
function localTokenMatches(given) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh');
  let expected;
  try { expected = readFileSync(localTokenPath(home), 'utf8').trim(); } catch { return false; }
  if (expected.length < 32) return false;
  const a = Buffer.from(given), b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
function localAuthorized(req) {
  const socket = req.socket ?? req.connection;
  const remote = String(socket?.remoteAddress ?? '');
  if (remote !== '127.0.0.1' && remote !== '::1' && remote !== '::ffff:127.0.0.1') return false;
  const given = String(req.headers?.['x-dsh-local-token'] ?? '');
  if (!given) return false;
  return localTokenMatches(given);
}
/**
 * DSH 0.3.0 起 webServer 派发前按路由的 auth 规则认证（默认 required）。带有效本地令牌的脚本请求
 * 没有浏览器会话，这里放行为 anonymous；令牌和来源地址仍由 handler 里的 localAuthorized 再验。
 * 规则函数收到的是 WebAuthRequest，headers 可能是 Headers 对象。0.2.2 不认这个字段，原样存着不用。
 */
export function routeAuth(request) {
  const headers = request.headers;
  const given = typeof headers?.get === 'function' ? headers.get('x-dsh-local-token') : headers?.['x-dsh-local-token'];
  return given && localTokenMatches(String(given)) ? 'anonymous' : 'required';
}
/**
 * @param peer - 0.3.0：webServer 派发前认证好的身份，直接认
 * @param hostAuthenticates - 宿主自己认证过（0.3.0）；此时没有 peer 就是没通过，不再去问 connection
 */
export function authorize(ctx, req, peer, hostAuthenticates = false) {
  if (localAuthorized(req)) return;
  // 0.2.2：webServer 不认证，自己问 connection。0.3.0 这么问会报 connection.authentication 没有 inject。
  const admission = peer !== undefined ? { peer } : hostAuthenticates ? undefined : requestAdmission(ctx, req);
  if (!admission || 'rejection' in admission || admission.peer?.principal?.kind !== 'owner') throw invalid('仅限已认证的 owner', 403);
}
function requestAdmission(ctx, req) {
  const connection = ctx.get('connection');
  if (!connection?.admit) throw invalid('认证服务不可用', 503);
  return connection.admit(req);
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
const SESSION_OPS = new Set(['title', 'archive']);
export function handler(ctx, store, hostAuthenticates = false, log = null) {
  return async (req, res, peer) => {
    let status = 200, payload, extra;
    let command;
    try {
      authorize(ctx, req, peer, hostAuthenticates);
      command = req.method === 'POST' ? await body(req) : undefined;
      if (req.method === 'GET') payload = store.sweep();
      else if (req.method === 'POST' && SESSION_OPS.has(command?.op)) extra = await sessionOp(ctx, command, store);
      else if (req.method === 'POST') payload = store.mutate(command);
      else throw invalid('不支持此请求方法', 405);
      if (extra) payload = { ...store.sweep(), ...extra };
      if (payload && !payload.error) {
        // 老库没有 folders 这一块。这里总是带上（没有就补一个空对象）：
        // 客户端靠「快照里有没有这个键」判断宿主半边是不是支持文件夹标签 / 雪藏 / 置顶的新版。
        if (!payload.folders || typeof payload.folders !== 'object') payload = { ...payload, folders: {} };
        payload.sessions = cachedCatalog(process.env.DSH_HOME || join(homedir(), '.dsh'));
        if (log && req.method === 'POST' && command && typeof command === 'object') {
          // 日志分两级：客户端自动打标在请求里带了 auto:true → auto；其余（界面点击、脚本）→ user。
          log.write(command.auto === true ? 'auto' : 'user', (extra ? '会话操作：' : '') + describeCommand(command, payload));
        }
      }
    } catch (error) {
      status = error.status ?? 500;
      payload = { error: status === 500 ? '操作失败，原数据未被覆盖。请检查磁盘与 Host 日志。' : error.message };
      if (status === 500) console.error('[dsh-session-labels]', error);
      if (log && req.method === 'POST' && command && typeof command === 'object') {
        log.write(command.auto === true ? 'auto' : 'user', '失败：' + describeCommand(command, undefined) + ' → ' + error.message);
      }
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
  // v1.0.0 may have read this file while ignoring the new flags.
  const hasDisplay = Object.values(config.style ?? {}).some(spec => spec && ['showInSidebar', 'showColor'].some(key => typeof spec[key] === 'boolean'));
  const hash = createHash('sha1').update(hasDisplay ? 'tag-display-v1:' : '').update(raw).digest('hex');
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
    if (tag.name !== '等待中') {
      const display = Object.fromEntries(['showInSidebar', 'showColor'].filter(key => typeof spec[key] === 'boolean').map(key => [key, spec[key]]));
      if (Object.keys(display).length) store.mutate({ op: 'style', id: tag.id, ...display });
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
  if (PROGRESS_SCOPES.includes(config.progress)) {
    try { store.mutate({ op: 'progress', value: config.progress }); }
    catch (error) { console.warn('[session-label-tabs] 配置进度条统计范围被拒绝：' + error.message); }
  }
  try { store.mutate({ op: 'config', hash }); } catch { /* 指纹写不进去只影响去重 */ }
  return true;
}

/** 永久雪藏的标记时刻：与 store 的 FOREVER 一致（2145 年才到，等同永不自动解除）。 */
export const FOREVER = 4102444800000;

/**
 * 把「本会话被雪藏」和用户写的原因交给 AI（用户 2026-12-10：「ai吃不到永久雪藏的提示词」）。
 * 做法与 time-inject / basic-memory-inject 一致：注册一条 systemPrompt runtime context，
 * 每步渲染时按当前会话 id 现读标签库——雪藏解除后这条自动消失（返回空串）。
 * 会话所在的文件夹被雪藏时也写一行：整个文件夹一起雪藏，里面的每个会话都读得到。
 * @param store        标签库
 * @param context      宿主传进来的 { agent }（agent.session.id 就是当前会话）
 * @param workspaceOf  { 会话 id: 工作区 id }，会话目录里的；不给就只看会话自己的雪藏
 * @param workspaces   { 工作区 id: { title, path } }，用来写出文件夹的名字
 * @returns 提示文本；没雪藏、不是会话上下文、读库失败都返回空串
 */
export function snoozePrompt(store, context, now = Date.now(), workspaceOf, workspaces = {}) {
  try {
    const id = context?.agent?.session?.id ?? context?.agent?.id ?? null;
    if (!id) return '';
    const state = store.snapshot();
    const lines = [];
    const why = note => '雪藏原因：' + (note || '（用户没写原因）');
    const when = until => until >= FOREVER
      ? '已永久雪藏（不会自动解除）'
      : '已雪藏到 ' + new Date(until).toLocaleString('zh-CN', { hour12: false }) + '（到点自动解除）';
    const until = Number(state?.snoozes?.[id]);
    if (until > now) {
      lines.push('[session-labels] 本会话' + when(until) + '。', why(String(state?.notes?.[id] || '').trim()));
    }
    const key = workspaceOf?.[id];
    const folderUntil = key ? folderHeldUntil(state?.folders, key, now) : 0;
    if (folderUntil) {
      const folder = state.folders[key];
      lines.push('[session-labels] 本会话所在的文件夹「' + (workspaces[key]?.title || key) + '」' + when(folderUntil) + '，整个文件夹一起雪藏。', why(String(folder.note || '').trim()));
    }
    if (!lines.length) return '';
    lines.push('雪藏的意思是「先放着、别推进」：不要主动开工，也不要替用户重新排优先级；用户在这个会话里说话会自动解除雪藏。');
    return lines.join('\n');
  } catch { return ''; }
}

/**
 * 用户在一个会话里说了话：解除这个会话的雪藏；它所在的文件夹被雪藏着的话一并解除
 * （用户 2026-11-27：「一旦对话就解除时间压制」，文件夹同理）。
 * @param workspaceOf { 会话 id: 工作区 id }
 */
export function releaseOnPrompt(store, sessionId, workspaceOf, now = Date.now()) {
  const state = store.snapshot();
  if (state.snoozes?.[sessionId] !== undefined) store.mutate({ op: 'unsnooze', sessionId, responded: true });
  const key = workspaceOf?.[sessionId];
  if (key && folderHeldUntil(state.folders, key, now)) store.mutate({ op: 'folderUnsnooze', workspaceId: key });
}

/** 新会话自动带上的标签名（用户 2026-12-06：「我所有的新的东西，默认给一个一直跑标签」）。 */
export const DEFAULT_TAG = '一直跑';

/**
 * 新会话建好那一刻补上默认标签。
 * 之前在客户端做，依赖浏览器开着且已刷新；宿主侧挂在 session/created 上就与界面无关（用户 2026-12-10 反复反馈漏标）。
 * 幂等：已经有这个标签就什么都不做。
 * @returns true 表示这次真的写入了
 */
export function autoTagSession(store, session) {
  try {
    const id = session?.id ?? session?.header?.id;
    if (!id) return false;
    const state = store.snapshot();
    const tag = (state.tags || []).find(item => item.name === DEFAULT_TAG);
    if (!tag) return false;
    if ((state.assignments?.[id] || []).includes(tag.id)) return false;
    store.mutate({ op: 'assign', id: tag.id, sessionId: id, enabled: true });
    return true;
  } catch (error) {
    console.warn('[session-label-tabs] 新会话默认标签没打上：' + error.message);
    return false;
  }
}

/**
 * 登记网页路由。同一路径上已经有一份登记（宿主报 duplicate exact route）时，只有一种说得通的情况：
 * 上一代插件实例被热重载换掉时没收尾干净，路由还挂在表里。2026-12-17 出过：上一代的收尾在中途抛了错，
 * 没走到摘路由那一步，新一代登记路由就撞车、没登记上，接口一直是旧代码在答。
 * 路径是自己插件的，接管过来；别的情况照旧把错抛出去。
 */
export function registerRoute(webServer, route) {
  try { return webServer.register(route); }
  catch (error) {
    const table = webServer.exact;
    if (!/duplicate exact route/.test(String(error?.message ?? '')) || !(table instanceof Map) || !table.has(route.path)) throw error;
    table.delete(route.path);
    console.warn('[session-label-tabs] ' + route.path + ' 上留着上一代实例的路由登记（热重载没收尾干净），已接管');
    return webServer.register(route);
  }
}

export function apply(ctx) {
  ctx.inject(['webServer', 'connection'], scoped => {
    scoped.effect(() => {
      const home = process.env.DSH_HOME || join(homedir(), '.dsh');
      const dir = join(home, 'session-labels');
      const file = join(dir, CONFIG_NAME);
      // 收尾逐项做、互不影响：任何一项抛错都不能挡住后面的。2026-12-17 热重载时，上一代的收尾在中途抛错，
      // 路由没摘、库没关，新一代登记路由就撞了车。自己建的资源（路由、落盘地址、配置监听、库）排在前面先收。
      const disposers = [];
      const keep = dispose => { if (typeof dispose === 'function') disposers.push(dispose); return dispose; };
      const store = openStore(join(dir, 'labels.sqlite'));
      disposers.push(() => store.close());
      // 滚动操作日志（labels.log，满了轮转成 .1/.2/.3）：分 user（用户操作）/ auto（自动操作）两级。
      const log = createLog(join(dir, 'labels.log'));
      // 监听 labels.sqlite 文件变化，实现标签的热加载（不需要重启插件）
      const dbFile = join(dir, 'labels.sqlite');
      let lastMtime = 0;
      watchFile(dbFile, { interval: 1500 }, () => {
        try {
          const stats = require('node:fs').statSync(dbFile);
          if (stats.mtimeMs > lastMtime) {
            lastMtime = stats.mtimeMs;
            // 强制重新读取数据库快照，客户端会通过订阅自动更新
            store.snapshot();
          }
        } catch (error) { console.warn('[session-label-tabs] 数据库热重载失败：' + error.message); }
      });
      disposers.push(() => unwatchFile(dbFile));
      // webServer.authPolicy 是 0.3.0 才有的：那之后请求由宿主先认证，handler 收 peer。
      const hostAuthenticates = typeof scoped.webServer.authPolicy === 'function';
      // 路由先登记：登记不上就没有后面的监听和订阅，也就没有别的东西要回滚（只有刚打开的库，关掉再抛）
      try { keep(registerRoute(scoped.webServer, { kind: 'exact', path: ROUTE, auth: routeAuth, handler: handler(scoped, store, hostAuthenticates, log) })); }
      catch (error) { store.close(); throw error; }
      const profile = scoped.get?.('profileContext')?.name || process.env.DSH_PROFILE || 'default';
      keep(publishEndpoint(scoped.webServer, endpointPath(home, profile), profile));
      try { ensureLocalToken(localTokenPath(home)); }
      catch (error) { console.warn('[session-label-tabs] 本地令牌写入失败，脚本通道不可用：' + error.message); }
      if (!(() => { try { readFileSync(file, 'utf8'); return true; } catch { return false; } })()) seedConfig(store, file);
      try { if (applyConfig(store, file)) log.write('auto', '应用配置文件 labels.config.json'); } catch (error) { console.warn('[session-label-tabs] 配置应用失败：' + error.message); }
      watchFile(file, { interval: 1500 }, () => {
        try { if (applyConfig(store, file)) log.write('auto', '应用配置文件 labels.config.json（文件变化）'); } catch (error) { console.warn('[session-label-tabs] 配置应用失败：' + error.message); }
      });
      disposers.push(() => unwatchFile(file));
      // 一旦用户在被雪藏的会话里说话，就解除它的雪藏（所在文件夹的雪藏也一并解除）。
      keep(scoped.on('session/event', (session, event) => {
        const id = session?.id ?? session?.header?.id;
        if (id && isUserPrompt(event)) {
          const before = store.snapshot();
          releaseOnPrompt(store, id, cachedCatalog(home).workspaceOf);
          const after = store.snapshot();
          if (after.revision !== before.revision) log.write('auto', `用户发言，自动解除会话 ${String(id).slice(0, 16)} 的雪藏`);
        }
      }, { global: true }));
      // 新会话自动打默认标签：挂在宿主事件上，不依赖浏览器开着或刷新过。
      keep(scoped.on('session/created', session => {
        if (autoTagSession(store, session)) log.write('auto', `新会话自动打上默认标签「${DEFAULT_TAG}」：${String(session?.id ?? session?.header?.id ?? '').slice(0, 16)}`);
      }, { global: true }));
      // 雪藏状态与原因注入系统提示：AI 每步都读得到（用户 2026-12-10）。
      // systemPrompt 服务不存在时（纯 CLI 场景）自动跳过，标签本身不受影响。
      if (typeof scoped.inject === 'function') {
        try {
          keep(scoped.inject(['systemPrompt'], inner => {
            inner.effect(() => inner.systemPrompt.context({
              name: 'session-labels:snooze',
              order: 60,
              // 原因里可能有 {{ }}，关掉插值免得渲染抛错
              interpolate: false,
              // 每步现读会话目录：会话归到哪个文件夹、文件夹叫什么，都以当前为准（目录有 3 秒缓存）
              text: context => { const catalog = cachedCatalog(home); return snoozePrompt(store, context, Date.now(), catalog.workspaceOf, catalog.workspaces); },
            }));
          }));
        } catch (error) { console.warn('[session-label-tabs] 雪藏提示注入失败：' + error.message); }
      }
      return () => {
        for (const dispose of disposers.splice(0)) {
          try { dispose(); }
          catch (error) { console.warn('[session-label-tabs] 收尾时出错（不影响其余各项）：' + (error?.message || error)); }
        }
      };
    });
  });
}