# 发布说明 · Release Notes

## 版本与上游

- **包名**：`dsh-session-label-tabs`
- **版本**：`1.7.15`（2027-01-01）
- **源码**：<https://github.com/LAD021/dsh-session-label-tabs>
- **许可证**：MIT，见 [LICENSE](./LICENSE)
- **上游致敬**：Fork 自 youxia（fujingzhai）的 [dsh-session-labels](https://github.com/fujingzhai/youxia-dsh-plugins/tree/main/dsh-session-labels)，MIT。左侧页签条、分组与颜色标签双层模型、右键弹层与智能排序雏形来自上游；本仓库在其上扩展了文件夹优先、文件夹自身标签/置顶/雪藏、状态飞出层、进度条统计范围、分级滚动日志与 CLI/技能。上游版权归 youxia，本仓库修改以 MIT 发布。

## 安装

1. [开放插件市场](https://dshopen.org/zh/) 搜索 `dsh-session-label-tabs`；或
2. `git clone https://github.com/LAD021/dsh-session-label-tabs.git ~/.dsh/plugins/dsh-session-label-tabs`，在 profile 的 `dependencies` 中加入 `"dsh-session-label-tabs": "link:../../plugins/dsh-session-label-tabs"`、在 `dsh.profile.bundles` 追加 `"dsh-session-label-tabs"`，再重启 DSH。

市场收录以固定 GitHub 提交为安装来源（未发布 npm）；发布包所需文件 `index.js`、`client.js`、`cordis.patch.yml`、`package.json`、`LICENSE`、`README.md` 均位于仓库根目录，可直接安装。`package.json` 声明 `dsh.bundle.patch: ./cordis.patch.yml` 与 `engines.dsh: >=0.2.2-rc.1`。

## 已验证环境

- DSH `0.2.2-rc.1` ～ `0.3.0-rc.4`（Windows 11 桌面端实测；macOS 端加载与配置校验通过）
- Node `>= 24.9`
- 单测：`npm test` → 138/138；端到端：文件夹优先 49/49、tag-view 16/16、新建会话 6/6

## 安全口径

- 本地 HTTP 接口 `/youxia-session-labels/api` 只接受本机回环地址，并需 32 字节本地令牌（timing-safe 比较）或宿主认证：
  - DSH `0.3.0`+：由 `webServer.authPolicy` 先认证、`handler` 接收 `peer`，仅放行 `owner`；
  - DSH `0.2.2-rc.2`+：调用 `connection.admit(req)`（该版本起官方以 `admit` 替代旧 `requestRejection`），拿不到准入结论即拒绝，绝不退回只检查 Host / Origin / 回环地址。
- 不对敏感接口返回 `Access-Control-Allow-Origin: *`；请求体上限 16 KiB。
- 所有落盘路径都在 `DSH_HOME/session-labels` 下构造，不接受请求体传入的文件路径，无目录穿越面。
- 不读取、不转发用户凭据，不执行命令。

## 校验方式

```bash
git rev-parse HEAD        # 对应市场收录申请中的 40 位固定提交 SHA
npm test                  # 138/138
node -e "const p=require('./package.json'); console.log(p.name,p.version,p['dsh'].bundle.patch,p.engines.dsh,p.license)"
```
