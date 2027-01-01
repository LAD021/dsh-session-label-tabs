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
  assert.equal(module.followTarget({ ids: ['a'], mode: 'any', untagged: false, status: 'waiting' }), null, '状态视图不跟');
});

test('sessionMatches：状态视图只看会话的实时状态、和标签互斥；无任务一条会话都不留；单列表里无任务不筛', async () => {
  const module = await load();
  const live = { pending: new Set(['w1']), running: new Set(['r1', 'r2']) };
  const state = { assignments: { a: ['t'], b: [] }, folders: {} };
  const view = status => ({ ids: ['t'], mode: 'any', untagged: false, status });
  for (const id of ['a', 'b', 'w1', 'r1', 'x']) {
    assert.equal(module.sessionMatches(state, id, view('waiting'), undefined, live), live.pending.has(id), '等我 ' + id);
    assert.equal(module.sessionMatches(state, id, view('running'), undefined, live), live.running.has(id), '在跑 ' + id);
    assert.equal(module.sessionMatches(state, id, view('empty'), undefined, live), false, '无任务 ' + id);
  }
  // 带着标签的条件一起给也没用：状态视图优先
  assert.equal(module.sessionMatches(state, 'w1', view('waiting'), undefined, live), true, 'w1 没有标签 t，照样算命中');
  assert.equal(module.sessionMatches(state, 'a', { ids: ['t'], mode: 'any', untagged: false }, undefined, live), true, '没有状态就按标签算');
  assert.equal(module.sessionMatches(state, 'b', { ids: ['t'], mode: 'any', untagged: false }, undefined, live), false);
  assert.equal(module.statusOf({ status: 'waiting' }), 'waiting');
  assert.equal(module.statusOf({ status: 'bogus' }), '', '不认识的状态当作没有');
  assert.equal(module.statusOf({}), '');
  assert.equal(module.filterActive({ ids: [], untagged: false, status: 'running' }), true, '状态视图下不能让官方把筛过的子集存成手动顺序');
  const snapshot = { ids: ['a', 'b', 'n'], byId: { a: {}, b: {}, n: { blank: true } } };
  const idsOf = value => [...value.ids];
  assert.deepEqual(idsOf(module.filterSnapshot(snapshot, state, view('running'), {}, live)), ['n'], '空白会话照常保留');
  assert.deepEqual(idsOf(module.filterSnapshot(snapshot, state, view('empty'), {}, { grouped: false })), ['a', 'b', 'n'], '单列表里「无任务」不筛');
  assert.deepEqual(idsOf(module.filterSnapshot(snapshot, state, view('empty'), {}, { grouped: true })), ['n']);
  assert.deepEqual(idsOf(module.filterSnapshot(snapshot, state, view('waiting'), {}, live)), ['n']);
  assert.equal(module.filterSearch({ items: [{ sessionId: 'r1' }, { sessionId: 'b' }] }, state, view('running'), {}, live).items.length, 1, '搜索结果也按状态视图筛');
});

test('autoTags：新会话打默认标签「一直跑」；停在某个分组（单标签筛选）下新建时，默认放进这个分组', async () => {
  const module = await load();
  assert.equal(module.DEFAULT_TAG, '一直跑');
  const run = { id: 'run', name: '一直跑' }, think = { id: 'think', name: '深度思考' }, maint = { id: 'maint', name: '维护', showInSidebar: true, showColor: false };
  // vm 沙箱里造出来的数组原型不同，只把标签名摊平到本域再比较。
  const names = tags => [...module.autoTags(...tags)].map(tag => tag.name);
  assert.deepEqual(names([[run, think]]), ['一直跑'], '只带默认标签');
  assert.deepEqual(names([[think]]), [], '没有默认标签时什么都不打');
  assert.deepEqual(names([[]]), [], '标签还没读回来：什么都不打');
  // 停在某个分组下新建：默认带上这个分组（以及默认标签）
  const one = id => ({ ids: [id], mode: 'any', untagged: false });
  assert.deepEqual(names([[think, maint], one('maint')]), ['维护'], '没有默认标签时，带上当前分组');
  assert.deepEqual(names([[run, maint], one('maint')]), ['一直跑', '维护'], '有默认标签时两个都带');
  assert.deepEqual(names([[run, maint], { ids: [], mode: 'any', untagged: false }]), ['一直跑'], '全部视图不跟');
  assert.deepEqual(names([[run, maint], { ids: ['maint', 'think'], mode: 'any', untagged: false }]), ['一直跑'], '多选不跟');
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

test('autoTagPlan：给出的是完整的会话 id 字符串，去掉已归档 / 用户取消过 / 已有默认标签的', async () => {
  const module = await load();
  // 真实形态的会话 id："session-" + UUID
  const id = name => `session-${name.padEnd(8, '0')}-0000-4000-8000-000000000000`;
  const born = { fresh: [id('new'), id('archivd')], firstUse: [id('cancel'), id('tagged'), id('used')] };
  const plan = [...module.autoTagPlan(born, {
    archived: new Set([id('archivd')]), autoTagged: new Set([id('cancel')]), hasDefault: sid => sid === id('tagged'),
  })];
  assert.deepEqual(plan, [id('new'), id('used')]);
  // 每一项都是完整的 id（2026-12-13 的回归：循环里把 id 解构成了第一个字符）
  assert.ok(plan.every(id => typeof id === 'string' && id.length > 20));
  // 打标那一段必须是 `for (const id of plan)`，不能对字符串做数组解构
  const source = await readFile(join(root, 'client.js'), 'utf8');
  assert.match(source, /for \(const id of plan\)/);
  assert.doesNotMatch(source, /for \(const \[[^\]]*\] of plan/);
  // autoTagged 为 Map（id → 上次的 wanted 签名）时：签名一样才跳过；换了分组（签名变了）要重新打。
  const map = new Map([[id('used'), 'small'], [id('new'), 'other']]);
  assert.deepEqual([...module.autoTagPlan({ fresh: [id('new')], firstUse: [id('used')] }, {
    archived: new Set(), autoTagged: map, hasDefault: () => false, signature: 'small',
  })], [id('new')], '签名不同的那个要重打；签名相同的跳过（用户可能手动取消过）');
  assert.deepEqual([...module.autoTagPlan({ fresh: [], firstUse: [id('used')] }, {
    archived: new Set(), autoTagged: new Map([[id('used'), 'old']]), hasDefault: () => false, signature: 'small',
  })], [id('used')], '切换分组后签名变了 → 重新打');
});

test('staleAutoGroups：跟随分组自动打标时，把会话身上别的分组标签找出来（准备撤掉），颜色标签不动', async () => {
  const module = await load();
  const tags = [
    { id: 'g1', name: '一线研究', showInSidebar: true },
    { id: 'g2', name: '小事', showInSidebar: true },
    { id: 'c1', name: '快速结束', showInSidebar: false, showColor: true },
  ];
  const wanted = [tags[1]];
  // 会话身上同时有一线研究、小事、颜色标签 → 只把 一线研究 找出来
  assert.deepEqual([...module.staleAutoGroups(tags, ['g1', 'g2', 'c1'], wanted)], ['g1']);
  assert.deepEqual([...module.staleAutoGroups(tags, ['g2', 'c1'], wanted)], [], '没有别的分组就什么都不撤');
  assert.deepEqual([...module.staleAutoGroups(tags, ['g1'], [])], [], '不在分组下（wanted 没分组）不撤任何分组');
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
