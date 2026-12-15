# CopyLC 更新与兼容性检查

## 保证范围

CopyLC 使用 Hydro 现有业务路由、权限和数据。默认 UI 仍提供基础资源、公共前端 API、共享组件及内容安全处理。CopyLC 自己同步加载全部模板并持有独立 Nunjucks 缓存，不再依赖默认 UI 模板注册过程的完成时机。保留已启用插件的模板覆盖顺序和域模板。交互脚本通过 `/copylc-ui.js` 独立构建，在默认页面加载器运行前注册，不依赖默认 UI 扫描插件入口的时机。

未来上游接口可以发生破坏性变化，因此不能承诺任意未来提交直接运行都兼容。这里提供更新前检查、可复现回归和部署验收；接口变化必须在上线前修复。`compatibility.json` 记录已审查文件的 SHA256，统一 LF 后计算，与 Windows/WSL 换行无关。文件变化会让检查失败，提醒重新审查，不能直接批量刷新摘要绕过检查。

## 每次合并

1. 确认 `git status --short`，先保存自己的源代码，禁止覆盖工作区修改。读取 `git remote -v` 确认上游地址。
2. `git fetch upstream`，检查 `git log --oneline HEAD..upstream/master` 和 `git diff HEAD...upstream/master`。确认目标分支后执行 `git merge upstream/master`，按实际内容解决冲突。不要自动选择某一方全部覆盖。
3. `yarn install`，使用仓库要求的 Yarn 版本。Windows/WSL 共用依赖时保留 `supportedArchitectures` 的实际平台配置。
4. `yarn workspace @hydrooj/copylc-ui check`。若报告契约变化，逐项审查模板数据、路由、权限、公共导出、WebSocket 消息和内容过滤。需要隔离的呈现逻辑在 CopyLC 中实现；共享安全过滤的更新必须审查，避免保留过期安全实现。完成适配后才更新相关摘要及 `reviewedCommit`。
5. `yarn eslint packages/copylc-ui --max-warnings=0`；`yarn workspace @hydrooj/copylc-ui playwright install chromium`；`yarn workspace @hydrooj/copylc-ui test`；`yarn build:ui`。CI 每次提交和 PR 都运行 CopyLC 检查，失败时禁止部署。
6. 按下一节部署，再执行真实页面检查。测试通过只覆盖列出的场景，真实账号提交、比赛与插件页面仍需结合此次上游变更验收。

## 部署

先通过实际 PM2 配置确认服务用户、工作目录、解释器、PATH、插件配置和 Hydro 版本。全局 Hydro 与仓库 Hydro 可以是不同版本；仅运行全局命令不能证明运行的是刚合并的源码。

本机记录：Ubuntu、root、`/root/.hydro/addon.json`；工作区 `<仓库在 WSL 中的绝对路径>`。保留 `@hydrooj/ui-default`，启用 CopyLC，停用其他覆盖同名页面的主题。不要同时启用 SixthUI 和 CopyLC。以上路径只属于本机，其他环境先检查。

```powershell
wsl -d Ubuntu -u root -- pm2 describe hydrooj
wsl -d Ubuntu -u root -- cat /root/.hydro/addon.json
wsl -d Ubuntu -u root -- pm2 restart hydrooj
wsl -d Ubuntu -u root -- pm2 logs hydrooj --lines 40 --nostream
wsl -d Ubuntu -u root -- pm2 status
wsl -d Ubuntu -u root -- ss -ltnp
curl.exe --noproxy "*" http://localhost:8888/
```

确认日志有 `copylc-ui` 的 `Templates ready`、运行版本正确、PM2 稳定 online、监听非回环地址 `0.0.0.0:8888`、Windows HTTP 200 后，再保存 `pm2 save`。还需检查用户所在网络；本机 localhost 成功不代表局域网或公网放行。

```powershell
$env:COPYLC_BASE_URL='http://localhost:8888'
$env:COPYLC_PATHS='["/","/p","/p/P1000","/user/<uid>","/login","/record"]'
yarn workspace @hydrooj/copylc-ui test:live
```

`COPYLC_PATHS` 必须填部署中实际存在的页面。`COPYLC_BROWSER_CHANNEL=msedge` 可使用已安装的 Edge。报告与截图写入忽略的 `.cache/copylc-live/`。登录名片使用仅在测试浏览器替换响应的测试数据，不能代替真实登录验收，不写入数据库。

## 验证覆盖

- 侧栏依赖的上游网格、Sticky Kit 页面初始化及设置/Wiki 布局已纳入契约摘要。CopyLC 在 beforeLoading 阶段先移除目标侧栏的 `data-sticky`，再交给原生 sticky，必须保留 Hydro 先执行全部 beforeLoading 再执行 afterLoading 的顺序。升级后运行 `test` 中的 `sidebar.test.mjs` 以及部署上的 `test:sidebar-live`，检查 nested/direct 两种侧栏、原列宽、滚动停靠和导航避让。实际登录设置页没有自动化会话时，专项仅在浏览器响应中替换为原设置模板内容，不能宣称已完成真实登录验收。
- 页面页签通过现有 `vjTabInstance` 接管实例的 `switchToTab`，保留 `currentIndex`、`hasMemo`、`#tab-N` 和 `vjContentShow`，离页恢复实例方法。上游 `Tab.js`、编辑器语言页及其模板、`utils/pjax.js` 已加入契约检查；升级后重点检查这些字段、事件和 DOM 结构，不修改上游源文件。
- `test` 的 `choices.test.mjs` 使用真实 Hydro Tab 与 jQuery，检查选中指示器、双向高度变化、向下淡入淡出、快速键盘切换、减少动画、编辑器原监听器仅运行一次及嵌套菜单归属。
- 部署后设置 `COPYLC_BASE_URL`、`COPYLC_BROWSER_CHANNEL=msedge`，执行 `yarn workspace @hydrooj/copylc-ui test:choices-live`。使用临时 Edge 配置、原生 100%/200% 缩放、明暗主题和四种导航停靠位置验证个人页与系统状态；个人页替换账号导航模板，不代表真实登录。题面语言在现有双语题 `/p/P1000` 验证原 PJAX 事件与过渡，不替换题面响应、不写入 OJ；等待原 `vjPageFullyInitialized` 后操作，避免在原页面监听器尚未注册时测试。报告在忽略目录 `.cache/copylc-choices-live/`。

- 类型检查直接检查 CopyLC、实际 UI API 和 Monaco loader 返回类型。
- 所有 CopyLC 模板编译及静态引用检查，中英文新增键完整性检查。
- 模板缓存首次渲染、覆盖顺序、开发模式重新读取和失败行为。
- 工作区权限、比赛及题型边界，二进制语言排除并保留原提交页。
- 编辑器加载失败、存储禁用、立即提交、自测与提交请求参数、结构化判题消息、重连重新订阅、离页资源释放和异步响应隔离。
- 部署页面四种宽度的明暗主题、脚本异常、横向溢出、搜索键盘操作、切换按钮、名片位置和配色。
- 主题优先级为本机有效缓存 → 系统外观；检查系统变化、手动选择固定、跨标签页修改/删除/清空及存储受限行为，首屏在样式前恢复。
- `frontend/themes.json` 是 CopyLC 配色来源；检查颜色集中、两组变量一致、引用无缺失或循环。真实 Monaco 验证语法和界面颜色，普通 Hydro Monaco 实例的初始化与后续切换也纳入测试。升级 Monaco 后审查新增颜色键。
- 资源 URL 的 SHA256 必须与实际 JS/CSS 响应一致，JS 内容更新后 URL 自动变化；生产模式 Hydro Service Worker 下预先保留旧 JS/CSS，复现旧地址的主题按钮失效，再验证新地址下登录名片、主题切换、刷新及页面导航。该回归包含在现有 `test` 命令和 CopyLC CI 中。

部署后还须使用已访问过站点、保留 Service Worker 和缓存的浏览器复核。仅在全新无缓存浏览器通过不够；不得用清空全部站点数据代替资源更新验证。若上游 `service-worker.ts` 变化，必须复核 `?v=` 的处理和回归结果。

基础键盘和视觉检查不等于 WCAG 合规认证；版本与等级需另行确认。

2026-11-19 已审查两处共享前端变更并更新对应契约摘要：`utils/pjax.js` 将同一响应的片段替换合并为一次过渡，保持请求、历史及每片段生命周期事件；`partials/problem_sidebar_normal.html` 为原复制入口增加 `problem_sidebar_copy` 可覆盖块，默认输出与原权限条件不变。CopyLC题目页继承该侧栏并清空复制块，入口在首屏题目卡片中直接渲染。升级时保留这两项语义，执行 `tests/pjax.test.mjs`、`tests/browser.mjs`、`tests/page-motion.test.mjs` 及部署上的 `tests/problem-entry-live.mjs` / `test:page-motion-live`；实际双语题面的 `test:choices-live` 覆盖单片段PJAX回归。
