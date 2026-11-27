// 把 lib/rank.js（排序规则的唯一实现）内联进 client.js 的标记区。
// 用法: node scripts/build-client.mjs   （改了 lib/rank.js 之后跑一次）
import { readFileSync, writeFileSync } from 'node:fs';

const rank = new URL('../lib/rank.js', import.meta.url);
const client = new URL('../client.js', rank);
const START = '/* RANK_MODULE_START（由 scripts/build-client.mjs 从 lib/rank.js 生成，不要手改） */';
const END = '/* RANK_MODULE_END */';

// 客户端模块里函数体缩进 4 个空格；export 在内联时去掉（客户端工厂自己导出）。
// 换行符统一成 LF：克隆若按 CRLF 检出，空行会带 \r 而被当成非空行加上缩进。
const lines = readFileSync(rank, 'utf8').replace(/\r\n/g, '\n').trimEnd().replace(/^export (function|const) /gm, '$1 ').split('\n');
const current = readFileSync(client, 'utf8').replace(/\r\n/g, '\n');
// 结尾标记取最后一次出现：内联进来的模块自己的头注释里也会写到它。
const at = current.indexOf(START), end = current.lastIndexOf(END);
if (at < 0 || end < at) throw new Error('client.js 里找不到 RANK_MODULE 标记区');
const indent = current.slice(current.lastIndexOf('\n', at) + 1, at);
const body = [START, ...lines, END].map(line => (line ? indent + line : line)).join('\n');
const next = current.slice(0, at - indent.length) + body + current.slice(end + END.length);
// 内容没变就不写：client-hmr 盯着这个文件，每写一次线上侧栏就重新挂载一次（闪一下、滚回顶部）
if (next === current) console.log('client.js 已是最新（' + lines.length + ' 行），没有写入');
else { writeFileSync(client, next); console.log('client.js 已内联 lib/rank.js（' + lines.length + ' 行）'); }
