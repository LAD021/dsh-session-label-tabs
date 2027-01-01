// 操作日志模块（lib/log.js）的测试：滚动、分级、可读描述。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createLog, describeCommand, readLogTail, stamp } from '../lib/log.js';

function dir(t) {
  const d = mkdtempSync(join(tmpdir(), 'dsh-labels-log-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

test('createLog：写一行带时间、等级、消息；user / auto 两级', t => {
  const file = join(dir(t), 'labels.log');
  const log = createLog(file, { now: () => new Date(2027, 0, 1, 16, 20, 3) });
  assert.equal(log.write('user', '新建分组「小事」'), true);
  assert.equal(log.write('auto', '新会话自动打上默认标签'), true);
  const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
  assert.equal(lines.length, 2);
  assert.equal(lines[0], '2027-01-01 16:20:03 [user] 新建分组「小事」');
  assert.equal(lines[1], '2027-01-01 16:20:03 [auto] 新会话自动打上默认标签');
  assert.equal(stamp(new Date(2027, 10, 5, 3, 4, 5)), '2027-11-05 03:04:05');
});

test('createLog：超过上限就轮转，保留指定份数，旧文件按 .1 .2 排', t => {
  const file = join(dir(t), 'labels.log');
  const log = createLog(file, { maxBytes: 80, backups: 2, now: () => new Date(2027, 0, 1, 0, 0, 0) });
  // 一行约 66 字节（中文占 3 字节）；写 8 行会触发多次轮转
  for (let i = 0; i < 8; i++) log.write('user', '第 ' + i + ' 条操作，一点点填充内容');
  const names = readdirSync(join(file, '..')).sort();
  assert.deepEqual(names, ['labels.log', 'labels.log.1', 'labels.log.2'], '只保留 2 份旧日志 + 当前');
  const cur = readFileSync(file, 'utf8').trimEnd().split('\n');
  const one = readFileSync(file + '.1', 'utf8').trimEnd().split('\n');
  const two = readFileSync(file + '.2', 'utf8').trimEnd().split('\n');
  assert.ok(cur.at(-1).includes('第 7 条'), '当前文件有最新一条');
  assert.ok(one.at(-1).includes('第 6 条'), '.1 是上一次轮转下来的');
  assert.ok(two.at(-1).includes('第 5 条'), '.2 是最老的（再早的被丢掉）');
  // 写不进去只告警、不抛
  const dirAsFile = join(dir(t), 'd');
  mkdirSync(dirAsFile);
  const broken = createLog(dirAsFile);
  assert.equal(broken.write('user', '写不进去'), false, '目录当文件写：返回 false，不抛');
  // 目录不存在会自动创建
  const deep = createLog(join(dir(t), 'a', 'b', 'labels.log'));
  assert.equal(deep.write('user', '正常'), true);
});

test('readLogTail：取末尾 n 行；没有文件返回空数组', t => {
  const file = join(dir(t), 'labels.log');
  const log = createLog(file);
  for (let i = 0; i < 5; i++) log.write('user', '行 ' + i);
  assert.deepEqual(readLogTail(file, 2).map(l => l.split(' ').pop()), ['3', '4']);
  assert.equal(readLogTail(file, 100).length, 5);
  assert.deepEqual(readLogTail(join(dir(t), 'nope.log')), []);
});

test('describeCommand：每种操作一句中文', () => {
  const state = { tags: [{ id: 't-maint', name: '维护' }] };
  assert.equal(describeCommand({ op: 'create', name: '小事', showInSidebar: true }, state), '新建分组「小事」');
  assert.equal(describeCommand({ op: 'create', name: '快速结束', showInSidebar: false }, state), '新建标签「快速结束」');
  assert.equal(describeCommand({ op: 'assign', sessionId: 'session-1234567890abcdef', id: 't-maint', enabled: true }, state), '会话 session-12345678 加上「维护」');
  assert.equal(describeCommand({ op: 'assign', sessionId: 'session-1234567890abcdef', id: 't-maint', enabled: false }, state), '会话 session-12345678 去掉「维护」');
  assert.equal(describeCommand({ op: 'progress', value: 'pinned' }, state), '进度条统计范围 → pinned');
  assert.equal(describeCommand({ op: 'followFolder', sessionId: 'session-abcdef1234567890' }, state), '会话 session-abcdef12 改回跟随文件夹');
  assert.equal(describeCommand({ op: 'folderTags', workspaceId: 'ws-aaaaaaaaaaaaaaaa', tagIds: ['t-maint'] }, state), '文件夹 ws-aaaaaaaaaaaaa 标签设为 维护');
  assert.equal(describeCommand({ op: 'no-such-op' }, state), 'no-such-op');
  assert.equal(describeCommand(null, state), '');
});
