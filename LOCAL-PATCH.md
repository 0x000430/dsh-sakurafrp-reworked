# dsh-sakurafrp-reworked 1.0.0 — 免二次登录 + 手机端布局修复 + 数据目录迁移

本目录最初从上游 `dsh-sakurafrp@2.4.0` 完整复制后修改，并已重命名为
`dsh-sakurafrp-reworked`。这是独立 fork，版本号从 `1.0.0` 重新起算，
上游基线 `dsh-sakurafrp@2.4.0` 保留在 README 中说明。
目标是：公网访客只需输入插件的 SakuraFrp 访问密码，不再看到 DSH 的
「连接到此 Host（输入登录令牌 / 申请配对）」页面。

重命名范围包括 npm 包名、`cordis.patch.yml` 的模块名、Client 模块 id 和界面标题。
`/natfrp` 管理路由、`natfrp_*` Cookie 名称和 `natfrp` 行 id 保持原样。

数据目录改为 `~/.dsh/dsh-sakurafrp-reworked/`。首次启动会检查
`~/.dsh/dsh-sakurafrp/`（改名前的目录）以及更早的 `~/.dsh/dsh-natfrp/`，
若发现已有文件且新目录还没有 state.json，就复制到新目录：
state.json、gate-password.txt、token.txt、frpc 可执行文件等普通文件都会复制。
只复制不删旧目录，目标已有文件不覆盖；某个文件复制失败也会继续其它文件，
并继续从旧目录读取 frpc 作为兜底。这些是插件自己的数据文件，目录迁移由插件自己完成，
不依赖 DSH 的特殊支持。

## 原因

DSH 0.2.2-rc.2 起移除了 `ctx.connection.authenticatedUrl()`，当前 DSH
0.3.0-rc.4 的浏览器登录令牌改由 `@deepseek-ai/dsh-host-authentication-token`
通过 `webserver/entry-url` 事件提供。原插件只调用旧接口，拿不到 token，
所以密码门之后会落到 DSH 自己的登录页。

## 改动

- 新增 `launch-token.mjs`：
  - 监听带 `{ global: true }` 的 `webserver/entry-url`，从同源同路径、唯一
    `token` 的入口 URL 中提取启动令牌；
  - 没赶上 WebApp 的首次事件时，按需主动触发一次 `webserver/entry-url` 收集（与
    `dsh-client-remote-connection` 的 `tokenLoginUrl()` 做法一致），并做 5 秒冷却；
  - 兼容事件监听器先执行、入口数组后被其它监听器填充的顺序。
- `index.js`：网关的 `launchToken` 改用上述解析器；老版本 DSH 继续回退
  `ctx.connection.authenticatedUrl()`；不输出 token 明文、不落盘。
- 新增 `data-dir.mjs`：定义当前数据目录名与历史目录名，提供
  `migrateLegacyDataDir()` 复制迁移；`paths.mjs` 的 frpc 搜索顺序为
  新目录 → 旧 `dsh-sakurafrp` → 旧 `dsh-natfrp` → 最早的 `~/.dsh/bin`。
- `index.js`：模块加载时调用迁移函数；状态、密码、token 与 frpc 默认都使用新目录。
- `package.json`：版本改为 `1.0.0`，把 `launch-token.mjs`、`data-dir.mjs` 加入发布文件。
- 新增离线测试：`test/launch-token-test.mjs`、`test/dsh-auto-login-test.mjs`、
  `test/mobile-gridfix-test.mjs`；扩展 `test/state-test.mjs` 覆盖目录迁移/优先级/
  不覆盖已有配置，以及真实启动时自动发现旧 `dsh-sakurafrp` 数据的端到端验证。
- 修复与 dsh-pocket 手机端布局的冲突（2026-12-24）：`gate.mjs` 的 gridfix
  以前把 dsh-pocket 的 `grid-template-columns: minmax(0,1fr) 0 0 !important`
  当旧 bug 删掉，却留下它配套的 `_centerCol { grid-column:1 }`，主内容列宽变成 0。
  现在同一张样式表自带 `_centerCol` 回第 1 列规则时整张跳过，旧 dsh-web-mobile
  样式仍按原逻辑修复；新增 `test/mobile-gridfix-test.mjs` 锁回归。

## 实际登录链路

1. 公网请求通过插件自己的密码门（`natfrp_gate`）。
2. 网关首次 HTML 导航前取得 DSH 当前 Host 进程令牌，把根路径改为 `/?token=…`。
3. DSH 校验通过后 `303 ./` 并种下 `dsh-auth-*` Cookie；网关照常转发
   Set-Cookie，同时记录 `natfrp_tok` 防止重定向循环。
4. 后续请求携带 DSH Cookie，直接进入应用；WebSocket 照常透传。

这是把 DSH 的二次登录自动化，不是关闭 DSH 的认证：令牌只交给已经通过
访问密码的访客，DSH 的 Cookie / 签名校验仍然生效。能通过密码门的人仍可获得
与 owner 相同的 DSH 访问权限，密码必须足够强。

## 验证

已用 DSH 运行时自带 Node 24 执行项目的完整 `test-all.mjs`：
原 25 个套件加新增 3 个套件，共 **28 个套件、747/747 项断言全部通过**。
其中 `density-test.mjs`、`fixes-test.mjs`、`state-test.mjs` 会再 spawn Node 子进程，
在获准的完整访问模式下也全部通过。

新增的 `dsh-auto-login-test.mjs` 用遵循新版 DSH 根路径语义的假上游验证了：
只有插件密码 → 自动拿到启动令牌 → 换取 `dsh-auth-*` Cookie → 200 进入应用，
整条链路没有命中 DSH 的登录页。
