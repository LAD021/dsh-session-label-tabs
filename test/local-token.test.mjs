import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { authorize, ensureLocalToken, localTokenPath } from '../index.js';

function homeWithToken() {
  const home = mkdtempSync(join(tmpdir(), 'labels-local-'));
  mkdirSync(join(home, 'session-labels'), { recursive: true });
  return home;
}
const ctx = { get: () => { throw new Error('不应走到 owner 鉴权'); } };
const loopback = { socket: { remoteAddress: '127.0.0.1' }, headers: {} };

test('ensureLocalToken 生成 48 位令牌并复用同一个文件', () => {
  const home = homeWithToken();
  const file = localTokenPath(home);
  const first = ensureLocalToken(file);
  assert.match(first, /^[0-9a-f]{48}$/);
  assert.equal(ensureLocalToken(file), first);
  assert.equal(readFileSync(file, 'utf8').trim(), first);
});

test('带正确本地令牌的回环请求直接放行，不走 owner 鉴权', () => {
  const home = homeWithToken();
  const token = ensureLocalToken(localTokenPath(home));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    assert.doesNotThrow(() => authorize(ctx, { ...loopback, headers: { 'x-dsh-local-token': token } }));
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
});

test('令牌错误、缺失或来自非回环地址都退回 owner 鉴权', () => {
  const home = homeWithToken();
  const token = ensureLocalToken(localTokenPath(home));
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    assert.throws(() => authorize(ctx, { ...loopback, headers: { 'x-dsh-local-token': 'deadbeef' } }), /owner/);
    assert.throws(() => authorize(ctx, loopback), /owner/);
    const remote = { socket: { remoteAddress: '10.0.0.5' }, headers: { 'x-dsh-local-token': token } };
    assert.throws(() => authorize(ctx, remote), /owner/);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
});

test('没有令牌文件时本地头无效', () => {
  const home = homeWithToken();
  const previous = process.env.DSH_HOME;
  process.env.DSH_HOME = home;
  try {
    assert.throws(() => authorize(ctx, { ...loopback, headers: { 'x-dsh-local-token': 'a'.repeat(48) } }), /owner/);
  } finally {
    if (previous === undefined) delete process.env.DSH_HOME;
    else process.env.DSH_HOME = previous;
  }
});
