// 把 lib/rank.js（排序规则的唯一实现）内联进 client.js 的标记区。
// 用法: node scripts/build-client.mjs   （改了 lib/rank.js 之后跑一次）
import { readFileSync, writeFileSync } from 'node:fs';

const rank = new URL('../lib/rank.js', import.meta.url);
const client = new URL('../client.js', rank);
const START = '/* RANK_MODULE_START（由 scripts/build-client.mjs 从 lib/rank.js 生成，不要手改） */';
const END = '/* RANK_MODULE_END */';

// 客户端模块里函数体缩进 4 个空格；export 在内联时去掉（客户端工厂自己导出）。
const lines = readFileSync(rank, 'utf8').trimEnd().replace(/^export (function|const) /gm, '$1 ').split('\n');
const current = readFileSync(client, 'utf8');
// 结尾标记取最后一次出现：内联进来的模块自己的头注释里也会写到它。
const at = current.indexOf(START), end = current.lastIndexOf(END);
if (at < 0 || end < at) throw new Error('client.js 里找不到 RANK_MODULE 标记区');
const indent = current.slice(current.lastIndexOf('\n', at) + 1, at);
const body = [START, ...lines, END].map(line => (line ? indent + line : line)).join('\n');
writeFileSync(client, current.slice(0, at - indent.length) + body + current.slice(end + END.length));
console.log('client.js 已内联 lib/rank.js（' + lines.length + ' 行）');
