// 命令行脚本的纯函数：怎么找到服务、find 怎么挑会话和排输出。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { candidateUrls, pickSessions, sessionRows, formatRows, findWorkspace, folderRows, formatFolderRows } from '../lib/cli.js';

/** 临时 DSH 目录，session-labels 下放给定文件。 */
function home(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'dsh-labels-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, 'session-labels'));
  for (const [name, value] of Object.entries(files)) writeFileSync(join(dir, 'session-labels', name), typeof value === 'string' ? value : JSON.stringify(value));
  return dir;
}
const endpoint = (url, at) => ({ url, at, profile: 'x' });

test('找服务：--url 最先，其次环境变量 DSH_WEB_URL，末尾斜杠去掉', t => {
  const dir = home(t, { 'web-desktop.json': endpoint('http://127.0.0.1:1', 9) });
  assert.deepEqual(candidateUrls({ flagUrl: 'http://127.0.0.1:9/', env: { DSH_WEB_URL: 'http://127.0.0.1:8' }, home: dir }), ['http://127.0.0.1:9']);
  assert.deepEqual(candidateUrls({ env: { DSH_WEB_URL: 'http://127.0.0.1:8/' }, home: dir }), ['http://127.0.0.1:8']);
});

test('找服务：没有环境变量就读落盘文件，优先 desktop，其余按写入时间从新到旧', t => {
  const dir = home(t, {
    'web-e2e-shadow.json': endpoint('http://127.0.0.1:3', 30),
    'web-desktop.json': endpoint('http://127.0.0.1:1', 10),
    'web-other.json': endpoint('http://127.0.0.1:2', 20),
    'local.token': 'secret',
    'web-broken.json': '{not json',
  });
  assert.deepEqual(candidateUrls({ env: {}, home: dir }), ['http://127.0.0.1:1', 'http://127.0.0.1:3', 'http://127.0.0.1:2']);
  assert.deepEqual(candidateUrls({ env: {}, home: dir, profile: 'other' }), ['http://127.0.0.1:2']);
  assert.deepEqual(candidateUrls({ env: {}, home: dir, profile: 'nope' }), []);
});

test('找服务：目录不存在或一个发现文件都没有，返回空', t => {
  const dir = home(t, {});
  assert.deepEqual(candidateUrls({ env: {}, home: dir }), []);
  assert.deepEqual(candidateUrls({ env: {}, home: join(dir, 'nope') }), []);
});

test('find：按标题含关键词挑会话，不分大小写；不给关键词就全部有标题的', () => {
  const items = [{ sessionId: 'a', title: '学英语' }, { sessionId: 'b', title: '英语 学习' }, { sessionId: 'c', title: 'FSRS算法' }, { sessionId: 'd', title: '' }];
  assert.deepEqual(pickSessions(items, '英语').map(item => item.sessionId), ['a', 'b']);
  assert.deepEqual(pickSessions(items, 'fsrs').map(item => item.sessionId), ['c']);
  assert.deepEqual(pickSessions(items, '').map(item => item.sessionId), ['a', 'b', 'c']);
});

test('find 的输出：标签写成名字，带雪藏到几点', () => {
  const state = { tags: [{ id: 't1', name: '等待中' }], assignments: { a: ['t1', 'gone'] }, snoozes: { a: new Date(2026, 10, 27, 17, 0).getTime() } };
  const rows = sessionRows(state, [{ sessionId: 'a', title: '学英语', updatedAt: Date.now() - 3600000 }, { sessionId: 'b', title: '乙', updatedAt: Date.now() }]);
  assert.deepEqual(rows, [
    { sessionId: 'a', title: '学英语', updatedAt: rows[0].updatedAt, tags: ['等待中'], snoozedUntil: state.snoozes.a },
    { sessionId: 'b', title: '乙', updatedAt: rows[1].updatedAt, tags: [], snoozedUntil: null },
  ]);
  assert.deepEqual(formatRows(rows), ['a · 学英语 · 1小时前 · 等待中 · 雪藏到 17:00', 'b · 乙 · 0分钟前']);
});

test('find 的输出：所在文件夹手动维护标签时，标签按文件夹的写，会话自己的另列一行说明（v1.7.0，和侧栏同一条规则）；会话自己改过分组的以会话为准', () => {
  const W1 = 'w-manual-empty', W2 = 'w-manual-other';
  const state = { tags: [{ id: 't1', name: '维护', showInSidebar: true }, { id: 't2', name: '分组', showInSidebar: true },
    { id: 't3', name: '紧急', showInSidebar: false, showColor: true }],
  assignments: { a: ['t1', 't3'], b: ['t1'], c: [], d: ['t1'], e: ['t1'] },
  folders: { [W1]: { tags: [] }, [W2]: { tags: ['t2'] } },
  overrides: { e: true },
  sessions: { workspaceOf: { a: W1, b: W2, c: W2, d: 'w-auto', e: W2 } } };
  const rows = sessionRows(state, [
    { sessionId: 'a', title: '调参大系统', updatedAt: Date.now() }, { sessionId: 'b', title: '乙', updatedAt: Date.now() },
    { sessionId: 'c', title: '丙', updatedAt: Date.now() }, { sessionId: 'd', title: '丁', updatedAt: Date.now() },
    { sessionId: 'e', title: '戊', updatedAt: Date.now() },
  ]);
  assert.deepEqual(rows.map(row => [row.sessionId, row.tags, row.ownTags]), [
    ['a', ['紧急'], ['维护', '紧急']],  // 文件夹手动清空：分组不算；自己的颜色标签「紧急」永远生效
    ['b', ['分组'], ['维护']],         // 跟着文件夹换了分组，自己的「维护」收着
    ['c', ['分组'], []],               // 自己没有标签，跟着文件夹的
    ['d', ['维护'], undefined],        // 文件夹自动汇总：就是自己的，不另列
    ['e', ['维护'], undefined],        // 会话自己改过分组（overrides）：以会话自己为准，不看文件夹手动标签
  ]);
  const text = formatRows(rows);
  assert.equal(text[0], 'a · 调参大系统 · 0分钟前 · 紧急 · 自己的标签 维护、紧急 暂不生效（跟着所在文件夹的手动标签；在会话里改分组可覆盖）');
  assert.equal(text[1], 'b · 乙 · 0分钟前 · 分组 · 自己的标签 维护 暂不生效（跟着所在文件夹的手动标签；在会话里改分组可覆盖）');
  assert.equal(text[3], 'd · 丁 · 0分钟前 · 维护');
  assert.equal(text[4], 'e · 戊 · 0分钟前 · 维护');
});

// ── 文件夹（工作区）：认文件夹、每个文件夹一行、find 里带文件夹摊下来的雪藏（v1.4.0）──────────
const WS1 = 'ws-11111111-1111-4111-8111-111111111111', WS2 = 'ws-22222222-2222-4222-8222-222222222222';
const SESSIONS = {
  workspaces: { [WS1]: { title: 'dsh-plugin', path: 'E:\\work\\dsh-plugin' }, [WS2]: { title: 'smallcpu', path: 'E:\\lab\\smallcpu' } },
  workspaceOf: { a: WS1, b: WS1, c: WS2 },
  items: [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }],
};

test('认文件夹：先认完整 id，再认名字（不分大小写），最后认路径（整条相等或尾巴相等）；认不到、有歧义都照实说', () => {
  assert.equal(findWorkspace(SESSIONS, WS1).workspaceId, WS1);
  assert.equal(findWorkspace(SESSIONS, 'dsh-plugin').workspaceId, WS1);
  assert.equal(findWorkspace(SESSIONS, WS2).workspaceId, WS2);
  assert.equal(findWorkspace(SESSIONS, 'SMALLCPU').workspaceId, WS2);
  assert.equal(findWorkspace(SESSIONS, 'e:/lab/smallcpu/').workspaceId, WS2);
  assert.equal(findWorkspace(SESSIONS, 'E:\\lab\\smallcpu').workspaceId, WS2);
  assert.equal(findWorkspace(SESSIONS, 'lab\\smallcpu').workspaceId, WS2);
  assert.equal(findWorkspace(SESSIONS, 'cpu'), null, '只认尾巴相等的整段路径，不做子串匹配');
  assert.equal(findWorkspace(SESSIONS, ''), null);
  assert.equal(findWorkspace({}, 'x'), null);
  const twin = { workspaces: { x: { title: 'smallcpu', path: 'E:\\a' }, y: { title: 'smallcpu', path: 'E:\\b' } } };
  assert.deepEqual(findWorkspace(twin, 'smallcpu').ambiguous, ['smallcpu（E:\\a）', 'smallcpu（E:\\b）']);
});

test('folders 的输出：每个文件夹一行，写有效标签（手动 / 自动汇总）、雪藏、置顶、会话数', () => {
  const now = Date.now();
  const state = {
    tags: [{ id: 't1', name: '维护' }, { id: 't2', name: '论文' }],
    assignments: { a: ['t1'], b: ['t2'] },
    folders: { [WS1]: { tags: ['t1'] }, [WS2]: { snooze: now + 3600000, note: '', pinned: true } },
  };
  const rows = folderRows(state, SESSIONS, now);
  assert.deepEqual(rows.map(row => [row.title, row.tags, row.manual, row.pinned, row.total]), [
    ['dsh-plugin', ['维护'], true, false, 2],
    ['smallcpu', [], false, true, 1],
  ]);
  assert.equal(rows[1].snoozedUntil, now + 3600000);
  assert.deepEqual(folderRows({ ...state, folders: {} }, SESSIONS, now)[0].tags, ['维护', '论文'], '自动汇总 = 里面会话标签的并集');
  const text = formatFolderRows(rows);
  assert.equal(text[0], 'dsh-plugin · 标签：维护（手动） · 2 个会话');
  assert.equal(text[1], 'smallcpu · 没有标签 · 雪藏到 ' + (now + 3600000) + ' · 已置顶 · 1 个会话');
});

test('find 的输出：所在文件夹雪藏着的会话也带雪藏到几点（取会话自己的和文件夹的里面晚的）', () => {
  const now = Date.now();
  const state = { tags: [], assignments: {}, snoozes: { a: now + 1000 }, sessions: SESSIONS,
    folders: { [WS1]: { snooze: now + 7200000 }, [WS2]: { snooze: now - 1 } } };
  const rows = sessionRows(state, [{ sessionId: 'a' }, { sessionId: 'b' }, { sessionId: 'c' }], now);
  assert.deepEqual(rows.map(row => row.snoozedUntil), [now + 7200000, now + 7200000, null], 'a 取晚的；b 从文件夹摊下来；c 的文件夹雪藏已到期');
});
