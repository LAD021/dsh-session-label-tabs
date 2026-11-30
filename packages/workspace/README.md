# dsh-workspace-tags（侧边栏 fork · 实验，未启用）

> 1.0.0 稳定版**不含**这个包：桌面端跑的是根目录那套插件（DOM 适配 + 官方排序账本）。
> 保留它是因为已验证可替换官方 `ui-workspace`、页签与排序在内核里跑通，DSH 改版时是备选路线。
> 启用方法见文末「装上」；根插件那层侧栏包裹会自动跳过（`window.__DSH_WORKSPACE_TAGS__`）。

fork 自 `@deepseek-ai/dsh-client-ui-workspace` 0.2.2-rc.5（MIT，见 LICENSE）。
目的：把会话标签**做进侧边栏本体**，不再靠 wrapper 包一层、靠 DOM 注入改菜单。

## 目录

- `src/` —— 上游 TypeScript 源码（原样保留，方便对比与回流）
- `lib/index.js` —— Host 半边（空 apply）
- `lib/client.js` —— 构建产物：`window.__ModuleLoader__.load({id, factory(require)})`
- `build.mjs` —— esbuild 打包脚本（CSS module 打进 <style>；依赖借用桌面 profile 的 node_modules）
- `shims/clsx.cjs` —— clsx 的极简替身

## 构建

```powershell
cd packages/workspace
npm install --no-save esbuild@0.25.10
node build.mjs
```

外部依赖只保留宿主会提供的五个：`react`、`react/jsx-runtime`、`@deepseek-ai/cordis`、
`@deepseek-ai/dsh-client-store`、`@deepseek-ai/dsh-client-ui-primitives`；其余（util-*、
default-workspace 等）全部打进包内，否则客户端模块加载器解析不到。

## 装上（验证用）

在 profile 的 `cordis.patch.yml` 里停用官方入口，再插入本包：

```yaml
- id: ui-workspace
  disabled: true
- insert:
    - id: workspace-tags
      name: dsh-workspace-tags
```

并把包 `link:` 进 profile 的 `node_modules`。

## 状态

- [x] 构建链打通，产物与官方同格式（require 列表一致）
- [x] 在隔离 web 实例里替换官方侧栏成功渲染（55 行工作区/会话）
- [x] 标签页签（全部/未打标/各标签）画进侧栏，点击即筛选
- [x] 排序方式里原生「智能排序」（置顶 → 普通旧→新 → 等待中沉底）
- [x] 标签 Host 半边（存储 / HTTP API / 配置监听）搬进本包
- [ ] 行上标签色与图标徽标
- [ ] 右键打标菜单

## 注意

每次 DSH 升级都要把上游 `src/` 的新版本合回来，否则会漏掉官方修复。