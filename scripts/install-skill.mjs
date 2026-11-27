// 把技能装进技能目录（默认 ~/.agents/skills）：SKILL.md 里的 {{CLI}} 换成本机 scripts/labels.mjs 的绝对路径。
// 用法: node scripts/install-skill.mjs [--dir <技能目录>]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const name = 'dsh-session-labels';
const args = process.argv.slice(2);
const dir = args.includes('--dir') ? args[args.indexOf('--dir') + 1] : join(homedir(), '.agents', 'skills');
const source = fileURLToPath(new URL('../skills/' + name + '/SKILL.md', import.meta.url));
const cli = fileURLToPath(new URL('./labels.mjs', import.meta.url)).replace(/\\/g, '/');
const target = join(dir, name, 'SKILL.md');
mkdirSync(join(dir, name), { recursive: true });
writeFileSync(target, readFileSync(source, 'utf8').replaceAll('{{CLI}}', cli));
console.log('已安装：' + target + '\n脚本：' + cli);
