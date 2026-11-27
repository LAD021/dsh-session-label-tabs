// 客户端模块冒烟测试：在 Node 里用桩加载 client.js，确保它至少能挂上。
// 这一条能挡住最常见的翻车：模块 id 与包名不一致、顶层引用错误、导出缺失。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = dirname(dirname(fileURLToPath(import.meta.url)));

function fakeReact() {
  const createElement = (type, props, ...children) => ({ type, props: props ?? {}, children });
  class Component {
    constructor(props) { this.props = props; }
    setState(partial) { this.state = { ...this.state, ...partial }; }
  }
  return {
    createElement, Fragment: 'Fragment', Component,
    useState: value => [value, () => {}],
    useMemo: (fn) => fn(),
    useCallback: fn => fn,
    useEffect: () => {},
    useRef: value => ({ current: value }),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
}

async function load() {
  const source = await readFile(join(root, 'client.js'), 'utf8');
  let captured = null;
  const sandbox = {
    window: {
      __ModuleLoader__: { load: options => { captured = options; } },
      setTimeout, clearTimeout,
    },
    document: {
      createElement: () => ({ style: {}, setAttribute() {}, appendChild() {}, classList: { add() {}, remove() {} } }),
      head: { append() {} },
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener() {}, removeEventListener() {},
      body: { appendChild() {} },
    },
    sessionStorage: { getItem: () => null, setItem() {} },
    fetch: async () => ({ ok: true, json: async () => ({ revision: 1, tags: [], assignments: {} }) }),
    console, setTimeout, clearTimeout, structuredClone, JSON, Math, Date, URL, Promise, Array, Object,
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(source, sandbox, { filename: 'client.js' });
  assert.ok(captured, '客户端没有调用 __ModuleLoader__.load');
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.equal(captured.id, pkg.name, '模块 id 必须等于包名，否则 DSH 挂不上客户端半边');
  const module = captured.factory(specifier => {
    if (specifier === 'react') return fakeReact();
    if (specifier === 'react-dom') return { createPortal: () => null };
    throw new Error('unexpected require: ' + specifier);
  });
  return module;
}

test('客户端模块能加载并导出 inject/apply', async () => {
  const module = await load();
  assert.ok(Array.isArray(module.inject) || module.inject, 'inject 缺失');
  assert.equal(typeof module.apply, 'function', 'apply 缺失');
});

test('模块 id 与 package.json name 一致', async () => {
  const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
  assert.match(pkg.name, /^dsh-/);
});
test('followTarget 只认单标签筛选', async () => {
  const module = await load();
  assert.equal(module.followTarget({ ids: ['a'], mode: 'any', untagged: false }), 'a');
  assert.equal(module.followTarget({ ids: [], mode: 'any', untagged: false }), null, '全部视图不跟');
  assert.equal(module.followTarget({ ids: [], mode: 'any', untagged: true }), null, '未打标视图不跟');
  assert.equal(module.followTarget({ ids: ['a', 'b'], mode: 'any', untagged: false }), null, '多标签不跟');
});

test('freshSessions 只返回比上一轮新出现的 id', async () => {
  const module = await load();
  // vm 沙箱里造出来的数组原型不同，先摊平到本域再比较。
  const fresh = (seen, ids) => [...module.freshSessions(seen, ids)];
  assert.deepEqual(fresh(new Set(['a', 'b']), ['a', 'b']), []);
  assert.deepEqual(fresh(new Set(['a', 'b']), ['a', 'b', 'c']), ['c']);
  assert.deepEqual(fresh(new Set(), ['x']), ['x']);
  assert.deepEqual(fresh(null, ['x']), [], '没有基准集合时不瞎标');
  assert.deepEqual(fresh(new Set(['a']), undefined), []);
});

test('tidyOrders：置顶不写、普通按时间正序（久未回复在前）、等待中沉底', async () => {
  const module = await load();
  const snapshot = {
    ids: ['s-old', 's-new', 's-pin', 's-wait-new', 's-wait-old', 's-other-ws', 's-blank'],
    byId: {
      's-old': { updatedAt: 100 },
      's-new': { updatedAt: 300 },
      's-pin': { updatedAt: 900 },
      's-wait-new': { updatedAt: 200 },
      's-wait-old': { updatedAt: 50 },
      's-other-ws': { updatedAt: 400 },
      's-blank': { updatedAt: 999, blank: true },
    },
  };
  const orders = module.tidyOrders(snapshot, {
    pinned: new Set(['s-pin']),
    waiting: new Set(['s-wait-new', 's-wait-old']),
    workspaceOf: {
      's-old': 'w1', 's-new': 'w1', 's-pin': 'w1',
      's-wait-new': 'w1', 's-wait-old': 'w1', 's-other-ws': 'w2',
    },
  });
  assert.deepEqual([...orders.w1], ['s-old', 's-new', 's-wait-old', 's-wait-new'], '普通按时间正序（久未回复在前），等待中同样正序沉底，置顶不进手动顺序');
  assert.deepEqual([...orders.w2], ['s-other-ws'], '别的工区各自排各自的');
  assert.equal(orders.w1.includes('s-pin'), false, '置顶交给宿主放最前');
  assert.equal(orders.w1.includes('s-blank'), false, '空白会话不参与排序');
});

test('tidyOrders/tidyOrdersFlat：被压制的夹在普通与等待中之间，按解锁时间升序', async () => {
  const module = await load();
  const snapshot = {
    ids: ['s-a', 's-b', 's-z1', 's-z2', 's-wait'],
    byId: {
      's-a': { updatedAt: 100 },
      's-b': { updatedAt: 200 },
      's-z1': { updatedAt: 300 },
      's-z2': { updatedAt: 400 },
      's-wait': { updatedAt: 50 },
    },
  };
  const snoozed = new Map([['s-z2', 2000], ['s-z1', 1000]]);
  const orders = module.tidyOrders(snapshot, {
    waiting: new Set(['s-wait']),
    snoozed,
    workspaceOf: Object.fromEntries(snapshot.ids.map(id => [id, 'w1'])),
  });
  assert.deepEqual([...orders.w1], ['s-a', 's-b', 's-z1', 's-z2', 's-wait'],
    '普通旧→新在前；压制段按解锁时间升序（s-z1 先解锁在前，不按活跃时间）；等待中沉底');

  const flat = module.tidyOrdersFlat(snapshot, { waiting: new Set(['s-wait']), snoozed });
  assert.deepEqual([...flat], ['s-a', 's-b', 's-z1', 's-z2', 's-wait'], 'flat 同款规则');

  // 解锁后（不再在 snoozes 里）回到普通段，按活跃时间排
  const ordersBack = module.tidyOrders(snapshot, {
    waiting: new Set(['s-wait']),
    snoozed: new Map(),
    workspaceOf: Object.fromEntries(snapshot.ids.map(id => [id, 'w1'])),
  });
  assert.deepEqual([...ordersBack.w1], ['s-a', 's-b', 's-z1', 's-z2', 's-wait'], '解锁后回普通段（等待中仍沉底）');
});

test('activeSnoozes：到期的压制不算，会话回普通段', async () => {
  const module = await load();
  const now = 10000;
  const snoozes = { 's-live': now + 60000, 's-due': now - 1, 's-just': now, 's-junk': 'abc' };
  const active = module.activeSnoozes(snoozes, now);
  assert.deepEqual([...active.keys()], ['s-live'], '只有还没到期的留下；刚到点、已过期、非法值都回普通段');
  assert.equal(module.activeSnoozes(undefined, now).size, 0);
  // 排序闭环：到期后同一条数据排回普通段
  const snapshot = { ids: ['s-old', 's-due'], byId: { 's-old': { updatedAt: 100 }, 's-due': { updatedAt: 50 } } };
  const workspaceOf = { 's-old': 'w1', 's-due': 'w1' };
  const before = module.tidyOrders(snapshot, { snoozed: module.activeSnoozes(snoozes, now - 2), workspaceOf });
  assert.deepEqual([...before.w1], ['s-old', 's-due'], '压制期间 s-due 沉到普通段之后');
  const after = module.tidyOrders(snapshot, { snoozed: module.activeSnoozes(snoozes, now + 2), workspaceOf });
  assert.deepEqual([...after.w1], ['s-due', 's-old'], '到期后按活跃时间回到原位（久未动的在前）');
});
