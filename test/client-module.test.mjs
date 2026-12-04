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
test('countable 把被压制的会话排除在统计之外', async () => {
  const module = await load();
  assert.equal(typeof module.countable, 'function', 'countable 必须导出');
  const now = 1_000_000;
  assert.deepEqual([...module.countable(['a', 'b', 'c'], { b: now + 1000, c: 4102444800000 }, now)], ['a']);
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

test('客户端导出的排序模块能跑（内联自 lib/rank.js，行为测试在 rank.test.mjs）', async () => {
  const module = await load();
  // 模块在 vm 沙箱里，数组原型不同：摊开成新数组再比。
  assert.deepEqual([...module.rankSessions({ items: [{ sessionId: 'old', updatedAt: 1 }, { sessionId: 'new', updatedAt: 9 }, { sessionId: 'held', updatedAt: 5 }],
    snoozes: { held: Date.now() + 60000 }, now: Date.now() })], ['old', 'new', 'held']);
  assert.equal(typeof module.unlockLabel, 'function');
  assert.equal(typeof module.rankPinned, 'function');
  assert.equal(typeof module.runningIds, 'function');
});
