import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outFile = resolve(here, 'lib/client.js');

const result = await build({
  entryPoints: [resolve(here, 'src/client/index.ts')],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  loader: { '.css': 'local-css' },
  jsxDev: false,
  alias: { clsx: resolve(here, 'shims/clsx.cjs') },
  // 依赖直接借用桌面 profile 已安装的那份（版本与宿主一致）。
  nodePaths: ['C:/Users/example/.dsh/profiles/desktop/node_modules'],
  // 只把宿主提供的那几个模块留成 require，其余（util-*、default-workspace 等）一律打进包里。
  external: ['react', 'react/jsx-runtime', '@deepseek-ai/cordis', '@deepseek-ai/dsh-client-store', '@deepseek-ai/dsh-client-ui-primitives'],
  logLevel: 'info',
  outfile: 'client.js',
  define: { 'process.env.NODE_ENV': '"production"' },
});

const js = result.outputFiles.find(file => file.path.endsWith('.js'))?.text ?? '';
const css = result.outputFiles.find(file => file.path.endsWith('.css'))?.text ?? '';
if (!js) throw new Error('构建没有产出 JS');
if (!css) throw new Error('构建没有产出 CSS（CSS module 没被识别）');

const pkg = JSON.parse(await readFile(resolve(here, 'package.json'), 'utf8'));
const styleId = pkg.name.replace(/[^a-z0-9-]/gi, '-') + '-styles';
const banner = [
  'window.__ModuleLoader__.load({',
  '  id: ' + JSON.stringify(pkg.name) + ',',
  '  factory(require) {',
  '    var module = { exports: {} }; var exports = module.exports;',
  '    var __css = ' + JSON.stringify(css) + ';',
  '    if (typeof document !== "undefined" && !document.getElementById(' + JSON.stringify(styleId) + ')) {',
  '      var __style = document.createElement("style");',
  '      __style.id = ' + JSON.stringify(styleId) + ';',
  '      __style.textContent = __css;',
  '      document.head.append(__style);',
  '    }',
  '',
].join('\n');
const footer = [
  '',
  '    return module.exports;',
  '  },',
  '});',
  '',
].join('\n');

await mkdir(dirname(outFile), { recursive: true });
await writeFile(outFile, banner + js + footer, 'utf8');
console.log('client.js ->', outFile, (banner.length + js.length + footer.length), 'bytes; css', css.length, 'bytes');