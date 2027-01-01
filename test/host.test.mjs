// 宿主半边集成测试：不依赖 DSH。用假的宿主上下文把真实的 HTTP 处理器挂到本机端口上，
// 走真实请求验：到期清扫、一对话就解除、置顶重排、没打标签的会话也进 items、网页地址落盘与 CLI。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const repo = fileURLToPath(new URL('..', import.meta.url));
const { publishEndpoint, registerRoute } = await import(pathToFileURL(join(repo, 'index.js')).href);
const A = 'session-11111111-1111-4111-8111-111111111111';
const B = 'session-22222222-2222-4222-8222-222222222222';
// 临时库里的那个工作区（文件夹）；id 和真实的一样是 UUID
const WS = 'ws-33333333-3333-4333-8333-333333333333';
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 起一个假的宿主：临时 DSH_HOME 里登记两个置顶会话（A 之后会打上「等待中」，B 不打任何标签）。 */
async function start() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-labels-home-'));
  mkdirSync(join(home, 'storages'), { recursive: true });
  writeJson(join(home, 'storages', 'workspace.json'), {
    version: 1,
    global: { archivedSessionIds: [], pinnedSessionIds: [A, B] },
    tables: { workspaces: { [WS]: { path: 'E:\\w', title: 'w', sessionIds: [A, B] } } },
  });
  mkdirSync(join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true });
  for (const [id, title] of [[A, '甲'], [B, '乙']]) {
    mkdirSync(join(home, 'sessions', 'g', id), { recursive: true });
    writeFileSync(join(home, 'sessions', 'g', id, 'session.v4.jsonl.zstd'), '');
    writeJson(join(home, 'storages', 'session_projcache', 'sessions', id + '.json'), {
      version: 1,
      record: { identity: { createdAt: Date.now() - 86400000, delegationDepth: 0 }, rows: { title: { val: title }, sessionListMetadata: { val: { blank: false, lastPromptAt: Date.now() - 3600000 } } } },
    });
  }
  process.env.DSH_HOME = home;
  const { apply, ROUTE } = await import(pathToFileURL(join(repo, 'index.js')).href);
  const services = {
    profileContext: { name: 'desktop' },
  };
  const listeners = {};
  let route, cleanup;
  const webServer = {
    register: ({ path, handler }) => { assert.equal(path, ROUTE); route = handler; return () => {}; },
    port: undefined,
    getOrigin() { return `http://127.0.0.1:${this.port}`; },
  };
  let promptSpec;
  const cleanups = [];
  cleanup = () => { for (const stop of cleanups.splice(0)) if (typeof stop === 'function') stop(); };
  const scoped = {
    effect: setup => { const stop = setup(); cleanups.push(stop); return stop; },
    on: (name, listener) => { listeners[name] = listener; return () => {}; },
    // 插件用 scoped.inject 注册系统提示注入；这里直接放行并暴露 systemPrompt
    inject: (_deps, ready) => { ready(scoped); return () => {}; },
    systemPrompt: { context: spec => { promptSpec = spec; return () => { promptSpec = undefined; }; } },
    webServer,
    get: name => services[name],
    logger: console,
  };
  apply({ inject: (_deps, ready) => ready(scoped) });
  const server = createServer((req, res) => route(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  webServer.port = server.address().port;
  const token = readFileSync(join(home, 'session-labels', 'local.token'), 'utf8').trim();
  const origin = `http://127.0.0.1:${server.address().port}`;
  const url = origin + ROUTE;
  const api = async command => {
    const res = await fetch(url, { method: command ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-DSH-Local-Token': token }, body: command ? JSON.stringify(command) : undefined });
    return res.json();
  };
  return {
    api, services, url, origin, home,
    // 宿主每步渲染系统提示时调的就是这个
    promptText: context => (promptSpec ? promptSpec.text(context) : ''),
    // 宿主派发过来的会话事件：真实发言 / 系统注入
    emit: (sessionId, source) => listeners['session/event']({ id: sessionId }, { type: 'user/message', data: { source } }),
    // 宿主建了新会话
    created: id => listeners['session/created']?.({ id }),
    stop: async () => { await new Promise(resolve => server.close(resolve)); cleanup(); rmSync(home, { recursive: true, force: true }); },
  };
}

test('新会话在宿主侧自动带上「一直跑」，重复触发不会重复写', async t => {
  const host = await start(); t.after(() => host.stop());
  // 临时库里没有这个标签就先建一个（真实环境里用户早就有了）
  const created = await host.api({ op: 'create', name: '一直跑', color: '#4ADE80' });
  const run = created.tags?.find(tag => tag.name === '一直跑');
  assert.ok(run, '默认标签存在，实际返回：' + JSON.stringify(created).slice(0, 300));
  const fresh = 'session-00000000-0000-4000-8000-000000000001';
  assert.equal((await host.api()).assignments[fresh], undefined, '建之前没有标签');
  host.created(fresh);
  assert.deepEqual((await host.api()).assignments[fresh], [run.id], '建好就带上默认标签');
  host.created(fresh);
  assert.deepEqual((await host.api()).assignments[fresh], [run.id], '再触发一次也不重复');
});

test('雪藏原因注入系统提示：AI 读得到原因，没雪藏的会话不受影响', async t => {
  const host = await start(); t.after(() => host.stop());
  const read = id => host.promptText({ agent: { session: { id } } });
  assert.equal(read(B), '', '没雪藏的会话不注入任何东西');
  await host.api({ op: 'snooze', sessionId: A, until: 4102444800000 });
  await host.api({ op: 'note', sessionId: A, text: '等评审回来再动' });
  const a = read(A);
  assert.match(a, /等评审回来再动/, '原因出现在提示里');
  assert.match(a, /永久雪藏/, '写明是永久雪藏');
  await host.api({ op: 'snooze', sessionId: B, until: Date.now() + 3600000 });
  await host.api({ op: 'note', sessionId: B, text: '明天再说' });
  const b = read(B);
  assert.match(b, /明天再说/, '定时雪藏也带原因');
  assert.match(b, /自动解除/, '定时雪藏写明到点解除');
  // 用户一说话就解除，提示随即消失
  host.emit(A, { kind: 'user' });
  assert.equal(read(A), '', '解除雪藏后不再注入');
});

test('永久压制与压制原因：经真实 HTTP 处理器落库并回读', async t => {
  const host = await start(); t.after(() => host.stop());
  const until = 4102444800000;
  const held = await host.api({ op: 'snooze', sessionId: A, until });
  assert.equal(held.snoozes[A], until, '永久压制存成永远到不了的时刻');
  const noted = await host.api({ op: 'note', sessionId: A, text: '等评审' });
  assert.equal(noted.notes[A], '等评审');
  const again = await host.api();
  assert.equal(again.snoozes[A], until, '回读仍然是永久，不会自己解锁');
  const cleared = await host.api({ op: 'unsnooze', sessionId: A });
  assert.equal(cleared.snoozes[A], undefined);
  const noNote = await host.api({ op: 'note', sessionId: A, text: '' });
  assert.equal(noNote.notes[A], undefined, '空串删掉原因');
});

test('快照：没打标签的会话也在 items 里', async t => {
  const host = await start(); t.after(() => host.stop());
  const tag = (await host.api({ op: 'create', name: '等待中', color: '#E5CECD' })).tags.find(item => item.name === '等待中');
  await host.api({ op: 'assign', id: tag.id, sessionId: A, enabled: true });
  const state = await host.api();
  // B 没有任何标签记录，也要带上明细（排序要覆盖它）
  assert.deepEqual(state.sessions.items.map(item => item.sessionId).sort(), [A, B].sort());
});

// ── 文件夹（工作区）自己的那一层（v1.4.0）────────────────────────────────────────

test('登记路由：同一路径上留着上一代实例的登记时接管过来；别的错照旧抛；正常时不多事', async t => {
  const host = await start(); t.after(() => host.stop());
  // 照宿主网页服务的写法造一个：重复的 (kind, path) 抛 duplicate，登记函数返回摘除函数
  const fake = () => {
    const exact = new Map();
    return { exact, register: route => { if (exact.has(route.path)) throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`); exact.set(route.path, route); return () => exact.delete(route.path); } };
  };
  const route = id => ({ kind: 'exact', path: '/youxia-session-labels/api', handler: id });
  const fresh = fake(), first = registerRoute(fresh, route('新'));
  assert.equal(fresh.exact.get(route().path).handler, '新', '没有旧登记时就是普通登记');
  assert.equal(typeof first, 'function');
  // 上一代没摘干净：表里是旧的
  const stale = fake();
  stale.register(route('上一代'));
  const taken = registerRoute(stale, route('新一代'));
  assert.equal(stale.exact.get(route().path).handler, '新一代', '接管后表里是新一代的处理函数');
  assert.equal(stale.exact.size, 1, '同一路径只有一份');
  taken();
  assert.equal(stale.exact.size, 0, '摘除函数摘的是新一代这一份');
  // 别的错不吞
  const broken = { exact: new Map(), register: () => { throw new Error('端口没起来'); } };
  assert.throws(() => registerRoute(broken, route('x')), /端口没起来/);
  // 报的是重复、但表里其实没有（不合常理）：也不接管，原样抛
  const odd = { exact: new Map(), register: () => { throw new Error('webserver: duplicate exact route "/youxia-session-labels/api"'); } };
  assert.throws(() => registerRoute(odd, route('x')), /duplicate/);
  // 线上这个宿主：接口活着（真实宿主上路由已登记）
  assert.equal((await host.api()).folders && typeof (await host.api()).folders, 'object');
});

test('文件夹的标签 / 置顶 / 雪藏：经真实 HTTP 处理器落库并回读；接口总是带 folders 和文件夹目录', async t => {
  const host = await start(); t.after(() => host.stop());
  const fresh = await host.api();
  assert.deepEqual(fresh.folders, {}, '还没动过文件夹也带一个空的 folders（客户端靠这个键认宿主半边是新版）');
  assert.deepEqual(fresh.sessions.workspaces, { [WS]: { title: 'w', path: 'E:\\w' } }, '文件夹目录：名字、路径');
  assert.deepEqual(fresh.sessions.workspaceOf, { [A]: WS, [B]: WS });
  const tag = (await host.api({ op: 'create', name: '维护', color: '#60A5FA' })).tags.find(item => item.name === '维护');
  const tagged = await host.api({ op: 'folderTags', workspaceId: WS, tagIds: [tag.id, tag.id] });
  assert.deepEqual(tagged.folders, { [WS]: { tags: [tag.id] } });
  const pinned = await host.api({ op: 'folderPin', workspaceId: WS, pinned: true });
  assert.deepEqual(pinned.folders[WS], { tags: [tag.id], pinned: true });
  const held = await host.api({ op: 'folderSnooze', workspaceId: WS, until: 4102444800000, note: '整个项目暂停' });
  assert.deepEqual(held.folders[WS], { tags: [tag.id], pinned: true, snooze: 4102444800000, note: '整个项目暂停' });
  // 校验失败的：原数据不动
  const rejected = await host.api({ op: 'folderTags', workspaceId: WS, tagIds: ['nope'] });
  assert.match(rejected.error, /标签/);
  const short = await host.api({ op: 'folderPin', workspaceId: 'ws-1', pinned: true });
  assert.match(short.error, /工作区 ID/);
  assert.deepEqual((await host.api()).folders[WS], held.folders[WS]);
  const cleared = await host.api({ op: 'folderUnsnooze', workspaceId: WS });
  assert.deepEqual(cleared.folders[WS], { tags: [tag.id], pinned: true });
  const auto = await host.api({ op: 'folderAuto', workspaceId: WS });
  assert.deepEqual(auto.folders[WS], { pinned: true }, '改回自动汇总只摘标签');
  const unpinned = await host.api({ op: 'folderPin', workspaceId: WS, pinned: false });
  assert.deepEqual(unpinned.folders, {}, '都撤掉后不留空壳');
});

test('文件夹雪藏也进系统提示（写出文件夹的名字和原因）；一对话连文件夹的雪藏一起解除', async t => {
  const host = await start(); t.after(() => host.stop());
  const read = id => host.promptText({ agent: { session: { id } } });
  await host.api({ op: 'folderSnooze', workspaceId: WS, until: Date.now() + 3600000, note: '等立项' });
  const text = read(A);
  assert.match(text, /所在的文件夹「w」已雪藏到 .+（到点自动解除），整个文件夹一起雪藏/);
  assert.match(text, /雪藏原因：等立项/);
  assert.equal(text.split('\n').length, 3, '一行文件夹雪藏 + 一行原因 + 一行说明（会话自己没雪藏，不出会话那一行）');
  // 会话自己也雪藏着：两段都写，会话的在前
  await host.api({ op: 'snooze', sessionId: B, until: 4102444800000 });
  const both = read(B);
  assert.match(both, /本会话已永久雪藏/);
  assert.ok(both.indexOf('本会话已永久雪藏') < both.indexOf('文件夹「w」已雪藏到'));
  // 用户在里面的一个会话里说话：会话自己的和文件夹的雪藏一起解除
  host.emit(B, { kind: 'user' });
  const state = await host.api();
  assert.equal(state.snoozes[B], undefined);
  assert.deepEqual(state.folders, {}, '文件夹雪藏一并解除，空壳不留');
  assert.equal(read(A), '');
  // 系统注入的不解除
  await host.api({ op: 'folderSnooze', workspaceId: WS, until: Date.now() + 3600000 });
  host.emit(A, { kind: 'time-context', form: 'snapshot' });
  assert.ok((await host.api()).folders[WS].snooze > Date.now(), '系统注入不解除文件夹雪藏');
});

test('到期清扫：到期的雪藏在出快照时搬进 released', async t => {
  const host = await start(); t.after(() => host.stop());
  // 余量留足：多个测试文件并行时机器会慢，120ms 会在第一次查询返回前就过期
  const until = Date.now() + 1500;
  await host.api({ op: 'snooze', sessionId: B, until });
  assert.equal((await host.api()).snoozes[B], until);
  await sleep(Math.max(0, until - Date.now()) + 200);
  const state = await host.api();
  assert.equal(state.snoozes[B], undefined);
  assert.equal(state.released[B], until);
});

test('一对话就解除：真实发言解除且不记 released；系统注入的 user/message 不解除', async t => {
  const host = await start(); t.after(() => host.stop());
  await host.api({ op: 'snooze', sessionId: B, until: Date.now() + 3600000 });
  host.emit(B, { kind: 'time-context', form: 'snapshot' });
  host.emit(B, { kind: 'model-selection', form: 'notice' });
  assert.ok((await host.api()).snoozes[B] > Date.now(), '系统注入不解除');
  host.emit(B, { kind: 'user' });
  const state = await host.api();
  assert.equal(state.snoozes[B], undefined);
  assert.equal(state.released[B], undefined, '人已经回话，不挂「刚解除」标记');
});

test('鉴权：不带本地令牌的请求被拒', async t => {
  const host = await start(); t.after(() => host.stop());
  const res = await fetch(host.url);
  assert.equal(res.status, 503, '假的宿主没有 connection 服务，落不到 owner 校验');
  assert.match((await res.json()).error, /认证/);
});

async function waitFor(file) {
  for (let i = 0; i < 40 && !existsSync(file); i++) await sleep(100);
  return existsSync(file);
}

test('网页地址落盘：端口就绪后才写 web-<profile>.json；撤销时删掉', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-labels-endpoint-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'web-x.json');
  const webServer = { port: undefined, getOrigin() { return `http://127.0.0.1:${this.port}`; } };
  const stop = publishEndpoint(webServer, file, 'x');
  assert.equal(existsSync(file), false, '端口没就绪不写');
  webServer.port = 4321;
  assert.ok(await waitFor(file), '端口就绪后写入');
  const data = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([data.url, data.profile, data.pid], ['http://127.0.0.1:4321', 'x', process.pid]);
  stop();
  assert.equal(existsSync(file), false, '撤销时删掉');
});

test('网页地址落盘：写不了只告警，不抛出', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-labels-endpoint-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const warnings = [];
  const warn = console.warn;
  console.warn = (...parts) => warnings.push(parts.join(' '));
  t.after(() => { console.warn = warn; });
  const stop = publishEndpoint({ port: 4321, getOrigin: () => 'http://127.0.0.1:4321' }, join(dir, 'no-such-dir', 'web-x.json'), 'x');
  assert.equal(warnings.length, 1, '端口已就绪，当场写、当场告警');
  assert.match(warnings[0], /落盘失败/);
  stop();
});

test('操作日志：用户操作记 [user]、自动操作（auto:true / 新会话默认标签）记 [auto]；轮转文件存在', async t => {
  const host = await start(); t.after(() => host.stop());
  const file = join(host.home, 'session-labels', 'labels.log');
  const tag = (await host.api({ op: 'create', name: '维护', color: '#60A5FA' })).tags.find(item => item.name === '维护');
  // 用户操作（不带 auto）→ user
  await host.api({ op: 'assign', id: tag.id, sessionId: A, enabled: true });
  // 自动操作（客户端自动打标带了 auto:true）→ auto
  await host.api({ op: 'assign', id: tag.id, sessionId: B, enabled: true, auto: true });
  // 宿主侧自动操作：新会话默认标签
  await host.api({ op: 'create', name: '一直跑', color: '#4ADE80' });
  host.created('session-00000000-0000-4000-8000-000000000009');
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.ok(lines.some(line => line.includes('[user]') && line.includes('加上「维护」')), '用户操作记 user 级');
  assert.ok(lines.some(line => line.includes('[auto]') && line.includes('加上「维护」')), '带 auto:true 记 auto 级');
  assert.ok(lines.some(line => line.includes('[auto]') && line.includes('一直跑')), '新会话默认标签记 auto 级');
  // 每行有时间戳 + 等级 + 消息
  assert.ok(lines.every(line => /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} \[(user|auto)\] /.test(line)), '格式统一');
  // 失败的请求也记日志（等级随来源）
  const bad = await host.api({ op: 'folderTags', workspaceId: WS, tagIds: ['nope'], auto: true });
  assert.match(bad.error, /标签/);
  assert.ok(readFileSync(file, 'utf8').includes('[auto] 失败：'), '失败也记日志');
});

test('CLI 经落盘文件找到宿主：find 按标题列出会话', async t => {
  const host = await start(); t.after(() => host.stop());
  assert.ok(await waitFor(join(host.home, 'session-labels', 'web-desktop.json')), '宿主应落盘网页地址');
  const run = (...args) => promisify(execFile)(process.execPath, [join(repo, 'scripts', 'labels.mjs'), ...args],
    { env: { ...process.env, DSH_HOME: host.home, DSH_WEB_URL: '', DSH_PROFILE: '' } });
  assert.deepEqual(JSON.parse((await run('find', '甲', '--json')).stdout).map(row => [row.sessionId, row.title]), [[A, '甲']]);
  assert.match((await run('find', '没有这个')).stdout, /没有标题含「没有这个」的会话/);
  assert.deepEqual(JSON.parse((await run('find', '--json')).stdout).length, 2);
  // 写操作走同一条路
  const tag = (await host.api({ op: 'create', name: '论文', color: '#5B8DEF' })).tags.find(item => item.name === '论文');
  assert.match((await run('tag', A, '论文')).stdout, new RegExp('已打标 ' + A + ' <- 论文'));
  assert.deepEqual((await host.api()).assignments[A], [tag.id]);
});
