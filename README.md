# XCAOJ · 社团在线评测平台

XCAOJ 是本社团基于 [Hydro OJ](https://github.com/hydro-dev/Hydro) 维护的分支，供不同专业的同学日常练习、参加专题训练和社团比赛，也用于组织大型比赛。我们沿用 Hydro 的题库、评测、比赛和权限系统，重点改进从选题、写代码到赛后复盘的体验。

## 社员使用指南

| 想做什么 | 从哪里开始 |
| --- | --- |
| 找一道题练习 | 进入题库 `/p`，按分类筛选，在详细列表和卡片之间切换。“其他”收录没有标签的题目。 |
| 跟进本月新题 | 首页的 **New 15** 列出本月首次公开的题目，按难度从高到低展示最多 15 道。 |
| 调试并提交 | 在支持代码工作区的题目页，边看题面边写代码，先用自己的输入自测，再正式提交并查看评测结果。比赛题沿用 Hydro 的比赛提交入口。 |
| 参加集训或比赛 | 从训练或比赛入口进入相应活动，按活动安排完成题目。赛后可结合提交记录和讨论复盘。 |
| 回看训练进度 | 在个人主页按日期查看活跃度和当天的题目，在排行榜 `/ranking` 查看 RP 与分项。可见范围由当前域的权限决定。 |

## 本分支新增了什么

### CopyLC 界面

[CopyLC](packages/copylc-ui/README.md) 是当前主要开发的前端。它重新布局了首页、题库、题目工作区、个人主页和排行榜。桌面端可以并排查看题面和编辑器，窄屏下两者上下排列。

- 导航栏可停靠在窗口四边，支持拖动、触屏和键盘操作。浏览器会记住停靠位置。
- 明暗主题默认跟随系统，也可手动切换。页面和 Monaco 编辑器共用配色，支持本机图片及动态背景。
- 题目工作区支持题面语言切换、本地草稿、自测和提交结果查看。可用操作取决于题型、比赛状态和提交权限。

### XCAOJ RP 与个人活跃度

[XCAOJ RP](packages/xcaoj-rp/README.md) 插件负责计分和排名，也为个人主页提供每日活跃度和按日查询题目的数据。RP 按当前域内已通过的公开题计算。

| 分项 | 选题范围 | 计算方式 |
| --- | --- | --- |
| Best 50 | 所有已通过的公开题 | 难度最高的 50 道题的难度总和 ÷ 50 |
| New 15 | **上一个完整自然月首次公开**且已通过的题目 | 难度最高的 15 道题的难度总和 ÷ 15 |

**RP = Best 50 + New 15**。空位按 0 分计算，同一道题可以同时计入两项。排行榜显示两位小数，排序使用完整分值。同分时按达到该分值的先后排名，历史记录缺少达到时间时按插件的并列规则处理。

例如，12 月首页展示 12 月新题，12 月的 New 15 分项统计 11 月首次公开的题目。11 月发布的题目在 12 月通过也能计入该分项。自然月按插件配置的时区划分。

### 其他界面

[SixthUI](packages/sixth-ui/README.md) 是六边形界面实验，**暂时暂停开发**。它与 CopyLC 覆盖同名模板，部署时只启用其中一个。

## 社团维护与构建

### 从源码构建

在仓库根目录操作。[CopyLC 持续集成](.github/workflows/copylc-ui.yml) 使用 Node.js 22 和 Yarn 4.18.1，在推送和提交拉取请求时检查前端与上游的兼容性。

```sh
corepack enable
yarn set version 4.18.1
yarn install
yarn eslint packages/copylc-ui --max-warnings=0
yarn workspace @hydrooj/copylc-ui check
yarn workspace @hydrooj/copylc-ui playwright install chromium
yarn workspace @hydrooj/copylc-ui test
yarn build:ui
```

CopyLC 依赖 `@hydrooj/ui-default` 提供的基础资源，需保留该包。合并上游更新时，参照 [CopyLC 升级说明](packages/copylc-ui/UPGRADING.md) 核对模板、接口和资源加载。

修改 RP 插件时，另行检查、测试和构建该包。

```sh
yarn eslint packages/xcaoj-rp --max-warnings=0
yarn workspace @hydrooj/xcaoj-rp check
yarn workspace @hydrooj/xcaoj-rp test
yarn workspace @hydrooj/xcaoj-rp build
```

首次启用插件前，按 [RP 安装与验证说明](packages/xcaoj-rp/README.md#安装与验证) 备份原有分数、分项、排名和等级。启用后运行 Hydro 原有的 `rp` 脚本重算。

### 在已有 Windows / WSL 环境中预览

新环境先按 [Hydro 文档](https://hydro.js.org/) 安装并配置基础服务。仓库的[一键部署脚本](packages/copylc-ui/scripts/deploy.mjs) 供社团现有的本机开发环境手动使用，运行前请核对以下条件。

- Windows 已安装 Node.js、Yarn 和仓库依赖，WSL 的 Ubuntu 会话可持续运行。
- Ubuntu 中已有 root 用户管理的 PM2 `hydrooj` 进程及保存的启动配置，工作目录指向当前仓库。MongoDB 和评测沙箱已就绪。
- `/root/.hydro/addon.json` 已启用 `@hydrooj/ui-default` 和当前仓库的 CopyLC。使用 RP 和活跃度功能还需启用 `xcaoj-rp`。

```powershell
node packages/copylc-ui/scripts/deploy.mjs
```

脚本构建 UI，检查插件和服务依赖，重启现有 Hydro 进程，并从 Windows 核对 [本机首页](http://localhost:8888/) 和前端资源摘要。脚本不会配置开机自启动。部署后可在 PowerShell 中验证实际页面和导航。

```powershell
$env:COPYLC_BASE_URL = 'http://localhost:8888'
yarn workspace @hydrooj/copylc-ui test:live
yarn workspace @hydrooj/copylc-ui test:navigation-live
```

## 项目来源与许可

本仓库的 `XCAOJ` 分支基于 [hydro-dev/Hydro](https://github.com/hydro-dev/Hydro) 修改，感谢 Hydro 开发团队和贡献者。上游的功能、版本历史与安装说明见 [Hydro 项目首页](https://github.com/hydro-dev/Hydro#readme) 和[英文说明](README-EN.md)。以下保留 Hydro 原项目的授权条款及鸣谢，许可全文见 [LICENSE](LICENSE)。

## 开源许可

本项目中 framework/ examples/ install/ 下的内容采用 MIT 协议授权，您可自由使用。
本项目中 packages/ui-default/ 下的内容仅采用 AGPL-3.0 进行授权。
项目其余部分使用双重许可：

1. 您可以在遵守 AGPL-3.0 许可证和下述附加条款章节的前提下免费使用这些代码：
2. 如确需闭源，您也可以联系我们购买其他授权。

### 附加条款

基于 AGPL3 协议第七条，您在使用本项目时，需要遵守以下额外条款：

1. 不可移除本项目的版权声明与作者/来源署名；（[AGPL3 7(b)](LICENSE#L356)）
2. 当重分发经修改后的本软件时，需要在软件名或版本号中采用可识别的方式进行注明；（[AGPL3 7(c)](LICENSE#L360)）
3. 除非得到许可，不得以宣传为目的使用作者姓名；（[AGPL3 7(d)](LICENSE#364)）

即：
在您部署 Hydro 时，需要保留底部的 `Powered by Hydro` 字样，其中的 `Hydro` 字样需指向 `hydro.js.org/本仓库/fork` 之一的链接。
若您对源码做出修改/扩展，同样需要以 AGPL-3.0-or-later 开源，您可以以 `Powered by Hydro, Modified by xxx` 格式在页脚注明。

## 贡献代码

参照 [CONTRIBUTING.md](CONTRIBUTING.md)

## 鸣谢

排名不分先后，按照链接字典序

- [GitHub](https://github.com/) 为 Hydro 提供了代码托管与自动构建。
- [criyle](https://github.com/criyle) 提供评测沙箱实现。
- [Vijos](https://github.com/vijos/vj4) 为 Hydro 提供了 UI 框架。

## Sponsors

- [云斗学院](https://www.yundouxueyuan.com)
