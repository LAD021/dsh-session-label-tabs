// 宿主半边集成测试：不依赖 DSH。用假的宿主上下文把真实的 HTTP 处理器挂到本机端口上，
// 走真实请求验：到期清扫、一对话就解除、置顶重排、没打标签的会话也进 items。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const A = 'session-11111111-1111-4111-8111-111111111111';
const B = 'session-22222222-2222-4222-8222-222222222222';
const writeJson = (file, value) => writeFileSync(file, JSON.stringify(value));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** 起一个假的宿主：临时 DSH_HOME 里登记两个置顶会话（A 之后会打上「等待中」，B 不打任何标签）。 */
async function start() {
  const home = mkdtempSync(join(tmpdir(), 'dsh-labels-home-'));
  mkdirSync(join(home, 'storages'), { recursive: true });
  writeJson(join(home, 'storages', 'workspace.json'), {
    version: 1,
    global: { archivedSessionIds: [], pinnedSessionIds: [A, B] },
    tables: { workspaces: { 'ws-1': { path: 'E:\\w', title: 'w', sessionIds: [A, B] } } },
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
    workspaceController: {
      calls: [],
      async unpinSession({ sessionId }) { this.calls.push('unpin:' + sessionId); },
      async pinSession({ sessionId }) { this.calls.push('pin:' + sessionId); },
    },
    workspaceRegistry: { pinnedSessionIds: [A, B] },
  };
  const listeners = {};
  let route, cleanup;
  const scoped = {
    effect: setup => { cleanup = setup(); },
    on: (name, listener) => { listeners[name] = listener; return () => {}; },
    webServer: { register: ({ path, handler }) => { assert.equal(path, ROUTE); route = handler; return () => {}; } },
    get: name => services[name],
    logger: console,
  };
  apply({ inject: (_deps, ready) => ready(scoped) });
  const server = createServer((req, res) => route(req, res));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const token = readFileSync(join(home, 'session-labels', 'local.token'), 'utf8').trim();
  const url = `http://127.0.0.1:${server.address().port}${ROUTE}`;
  const api = async command => {
    const res = await fetch(url, { method: command ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-DSH-Local-Token': token }, body: command ? JSON.stringify(command) : undefined });
    return res.json();
  };
  return {
    api, services, url,
    // 宿主派发过来的会话事件：真实发言 / 系统注入
    emit: (sessionId, source) => listeners['session/event']({ id: sessionId }, { type: 'user/message', data: { source } }),
    stop: async () => { await new Promise(resolve => server.close(resolve)); cleanup(); rmSync(home, { recursive: true, force: true }); },
  };
}

test('快照：没打标签的会话也在 items 里；置顶块需要重排时给出 pinsNeedSettle', async t => {
  const host = await start(); t.after(() => host.stop());
  const tag = (await host.api({ op: 'create', name: '等待中', color: '#E5CECD' })).tags.find(item => item.name === '等待中');
  await host.api({ op: 'assign', id: tag.id, sessionId: A, enabled: true });
  const state = await host.api();
  // B 没有任何标签记录，也要带上明细（排序要覆盖它）
  assert.deepEqual(state.sessions.items.map(item => item.sessionId).sort(), [A, B].sort());
  // 置顶顺序 [A(等待中), B]：等待中排在普通置顶前面 → 需要重排
  assert.equal(state.sessions.pinsNeedSettle, true);
});

test('到期清扫：到期的压制在出快照时搬进 released', async t => {
  const host = await start(); t.after(() => host.stop());
  const until = Date.now() + 120;
  await host.api({ op: 'snooze', sessionId: B, until });
  assert.equal((await host.api()).snoozes[B], until);
  await sleep(260);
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

test('settlePins：把普通置顶从下往上重新置顶（等待中的留在末尾）；已合规时不再写', async t => {
  const host = await start(); t.after(() => host.stop());
  const tag = (await host.api({ op: 'create', name: '等待中', color: '#E5CECD' })).tags.find(item => item.name === '等待中');
  await host.api({ op: 'assign', id: tag.id, sessionId: A, enabled: true });
  const first = await host.api({ op: 'settlePins' });
  assert.equal(first.ok, true);
  // 置顶 [A(等待中), B]：只需把 B 重新置顶（新置顶排最前），A 就落到末尾
  assert.deepEqual(host.services.workspaceController.calls, ['unpin:' + B, 'pin:' + B]);
  // 模拟宿主的注册表已经更新为新顺序
  host.services.workspaceRegistry.pinnedSessionIds = [B, A];
  await host.api({ op: 'settlePins' });
  assert.deepEqual(host.services.workspaceController.calls, ['unpin:' + B, 'pin:' + B], '已合规不再写');
});

test('鉴权：不带本地令牌的请求被拒', async t => {
  const host = await start(); t.after(() => host.stop());
  const res = await fetch(host.url);
  assert.equal(res.status, 503, '假的宿主没有 connection 服务，落不到 owner 校验');
  assert.match((await res.json()).error, /认证/);
});
