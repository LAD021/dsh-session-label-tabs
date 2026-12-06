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

test('autoTags：新会话默认带「一直跑」，开了自动跟随再追加当前标签', async () => {
  const module = await load();
  assert.equal(module.DEFAULT_TAG, '一直跑');
  const wait = { id: 'wait', name: '等待中' }, run = { id: 'run', name: '一直跑' }, fix = { id: 'fix', name: '维护' };
  const all = { ids: [], mode: 'any', untagged: false };
  const onWait = { ids: ['wait'], mode: 'any', untagged: false };
  const onRun = { ids: ['run'], mode: 'any', untagged: false };
  const onBoth = { ids: ['wait', 'fix'], mode: 'any', untagged: false };
  // vm 沙箱里造出来的数组原型不同，只把标签名摊平到本域再比较。
  const names = (tags, following, filter) => [...module.autoTags(tags, following, filter)].map(tag => tag.name);
  assert.deepEqual(names([wait, run, fix], false, all), ['一直跑'], '不在标签页签下也带默认标签');
  assert.deepEqual(names([wait, run, fix], false, onWait), ['一直跑'], '开关关着：停在别的标签下也不追加');
  assert.deepEqual(names([wait, run, fix], true, onWait), ['一直跑', '等待中'], '开关开着：默认标签在前，当前标签在后');
  assert.deepEqual(names([wait, run, fix], true, onRun), ['一直跑'], '当前标签就是默认标签时不重复');
  assert.deepEqual(names([wait, run, fix], true, onBoth), ['一直跑'], '多标签筛选不追加');
  assert.deepEqual(names([wait, fix], true, { ids: ['fix'], mode: 'any', untagged: false }), ['维护'], '库里没有默认标签就只按跟随走');
  assert.deepEqual(names([], true, onWait), [], '标签还没读回来：什么都不打');
});

test('newSessions：新出现且空白或刚建的算新会话；老的空白会话第一次被用到也算', async () => {
  const module = await load();
  const now = 1_000_000_000;
  // vm 沙箱里造出来的数组原型不同，先摊平到本域再比较。
  const run = (known, ids, byId) => { const r = module.newSessions(known, ids, byId, now); return { fresh: [...r.fresh], firstUse: [...r.firstUse], seen: [...r.next.seen], blank: [...r.next.blank] }; };
  const entry = (blank, age) => ({ blank, updatedAt: now - age });
  // 还没有基准：什么都不打，只记下见过谁、谁还空白
  const first = run(null, ['old', 'used'], { old: entry(true, 5 * 86400000), used: entry(false, 5 * 86400000) });
  assert.deepEqual(first, { fresh: [], firstUse: [], seen: ['old', 'used'], blank: ['old'] });
  const known = module.newSessions(null, ['old', 'used'], { old: entry(true, 5 * 86400000), used: entry(false, 5 * 86400000) }, now).next;
  // 新出现：空白的算，刚建的算，很久以前的（比如工作区被重新登记）不算
  assert.deepEqual(run(known, ['old', 'used', 'newBlank'], { old: entry(true, 1), used: entry(false, 1), newBlank: entry(true, 1) }).fresh, ['newBlank']);
  assert.deepEqual(run(known, ['old', 'used', 'newUsed'], { old: entry(true, 1), used: entry(false, 1), newUsed: entry(false, 30_000) }).fresh, ['newUsed']);
  assert.deepEqual(run(known, ['old', 'used', 'stale'], { old: entry(true, 1), used: entry(false, 1), stale: entry(false, 86400000) }).fresh, []);
  // 第一次被用到：上一轮还空白、这一轮不空白、而且是刚刚用的
  assert.deepEqual(run(known, ['old', 'used'], { old: entry(false, 2_000), used: entry(false, 1) }).firstUse, ['old']);
  assert.deepEqual(run(known, ['old', 'used'], { old: entry(false, 86400000), used: entry(false, 1) }).firstUse, [], '旧的会话记录姗姗来迟，不算被用');
  assert.deepEqual(run(known, ['old', 'used'], { old: entry(true, 1), used: entry(false, 1) }).firstUse, [], '还空白就不算');
  assert.deepEqual(run(known, ['used'], { used: entry(false, 1) }).firstUse, [], '会话已经不在列表里就不算');
  // 用过之后就不再空白，下一轮不会重复报
  const after = run(known, ['old', 'used'], { old: entry(false, 2_000), used: entry(false, 1) });
  assert.deepEqual(after.blank, []);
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
