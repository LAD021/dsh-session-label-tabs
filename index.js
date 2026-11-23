import { homedir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, watchFile, unwatchFile } from 'node:fs';
import { openStore, invalid } from './lib/store.js';
import { catalog } from './lib/sessions.js';

export const name = 'session-labels';
export const ROUTE = '/youxia-session-labels/api';
/**
 * 标签外观的配置文件（与 labels.sqlite 同目录）。
 * AI 或任何脚本改这个文件，插件会在 1.5 秒内把排序、颜色、图标应用上去；
 * 文件内容指纹会被记进库，所以手动在界面里改过的样式不会被反复覆盖。
 */
export const CONFIG_NAME = 'labels.config.json';
export function authorize(ctx, req) {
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
export function handler(ctx, store) {
  return async (req, res) => {
    let status = 200, payload;
    try {
      authorize(ctx, req);
      if (req.method === 'GET') payload = store.snapshot();
      else if (req.method === 'POST') payload = store.mutate(await body(req));
      else throw invalid('不支持此请求方法', 405);
      if (payload && !payload.error) payload.sessions = catalog(process.env.DSH_HOME || join(homedir(), '.dsh'), Object.keys(payload.assignments || {}));
    } catch (error) {
      status = error.status ?? 500;
      payload = { error: status === 500 ? '标签存储读写失败，原数据未被覆盖。请检查磁盘与 Host 日志。' : error.message };
      if (status === 500) console.error('[dsh-session-labels]', error);
    }
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(JSON.stringify(payload));
  };
}

/** 首次运行写一份跟当前状态一致的种子配置，让人和 AI 都有东西可改。 */
function seedConfig(store, file) {
  const state = store.snapshot();
  const style = {};
  for (const tag of state.tags) style[tag.name] = { color: tag.color, icon: tag.icon ?? '' };
  const config = {
    $comment: '改这个文件后约 1.5 秒生效：order 决定左右页签的先后，style 按标签名设置 color(#RRGGBB) 与 icon(任意 1-8 个可见字符)。',
    order: state.tags.map(tag => tag.name),
    style,
  };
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
    const command = { op: 'style', id: tag.id };
    if (typeof spec.color === 'string') command.color = spec.color;
    if (spec.icon !== undefined) command.icon = spec.icon;
    try { store.mutate(command); }
    catch (error) { console.warn('[session-label-tabs] 配置样式被拒绝（' + label + '）：' + error.message); }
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
      const store = openStore(join(dir, 'labels.sqlite'));
      if (!(() => { try { readFileSync(file, 'utf8'); return true; } catch { return false; } })()) seedConfig(store, file);
      try { applyConfig(store, file); } catch (error) { console.warn('[session-label-tabs] 配置应用失败：' + error.message); }
      watchFile(file, { interval: 1500 }, () => {
        try { applyConfig(store, file); } catch (error) { console.warn('[session-label-tabs] 配置应用失败：' + error.message); }
      });
      const stop = scoped.webServer.register({ kind: 'exact', path: ROUTE, handler: handler(scoped, store) });
      return () => { stop(); unwatchFile(file); store.close(); };
    });
  });
}
