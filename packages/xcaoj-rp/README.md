# XCAOJ RP

独立 Hydro 插件，不修改 Hydro 核心源码、路由、API 或数据库模型。启用后替换 RP 计算项，通过插件接管原 `rp` 脚本的执行函数，保留原脚本入口和每日任务。

## 计分规则

```text
best50 = 所有已 AC 的公开题中，难度最高的至多 50 道题的难度总和 / 50
new15  = 上一个完整自然月发布且已 AC 的公开题中，难度最高的至多 15 道题的难度总和 / 15
rp     = best50 + new15
```

- 不足数量的空位按 0 计分；无符合条件的题目时为 0。同一道题可同时进入两组，每组中每题只计一次。
- 使用当前域的题目与 AC 状态，包含用户自己发布的题目，排除隐藏题和已删除题目。完成状态为 Hydro 的 `STATUS.STATUS_ACCEPTED`，部分得分不计入。
- 优先使用已保存的 `difficulty`，0 级题贡献 0 分。缺少难度时使用原 `difficultyAlgorithm(nSubmit, nAccept)`，无估算结果时使用原回退值 5。
- 题目难度为 1–10 时，RP 范围为 0–20。保存未舍入的计算结果，界面继续沿用自身的显示精度。
- CopyLC 排行榜及名片固定显示两位小数，个人主页沿用现有小数显示；数据库及排序使用未舍入的完整 RP。排行榜模板位于 CopyLC 包内。
- 旧刷题分、比赛分及 `rpdelta` 不再参与总分。原 `rpdelta` 数据保留。分项写入已有 `rpInfo` 的 `best50`、`new15` 键。
- 每次 `record/judge` 后重算该提交用户，立即更新全域排名与等级；每日任务及管理员手动运行 `rp` 脚本重算所有用户。自动难度变化对其他用户的影响及自然月题目池切换，在全域重算时同步。

CopyLC 主页使用插件的 `handler/before/homepage` 钩子读取当前自然月首次公开的公开题，按 Hydro 难度降序展示前 15 道；该展示列表不改变 RP 计算仍使用的上一个完整自然月窗口。

## 个人主页活跃度

`activity.ts` 通过 `handler/after/UserDetail` 向原个人主页模板补充只读 `copylcActivity` 数据，不新增集合或索引，不修改原 RP 计算或提交记录。数据格式为 `{ available: true, timeZone, dayUrl, days: [{ date: 'YYYY-MM-DD', count: number }] }`；无记录权限时只返回 `{ available: false }`。`dayUrl` 通过 Hydro `handler.url` 生成，保留当前域路径。

- 统计当前域、所查看用户最近一年截至今天的全部提交，包含通过、未通过、等待判题和重复提交；自测、数据生成不计入。
- 按提交 `_id` 中的创建时间归日，不用判题时间，因此重判不会增加次数或改变日期；使用本包 `timeZone` 配置，缺少记录的日期补 0。
- 时间窗口从明天零点向前推一个自然年，右端不含明天；跨闰日自动包含 365 或 366 个自然日。
- 沿用原提交列表的记录权限、比赛分配组、榜单可见性和本人/其他人记录可见性；无法查看的比赛或作业不进入汇总，删除的比赛不进入汇总。
- 仅在请求个人主页时执行 MongoDB 聚合，不轮询、不逐页下载提交记录、不缓存不同访问者之间的权限结果。

### 按日题目只读查询

用户已明确授权新增 `xcaoj_rp_activity_day` 路由：`GET /user/:uid/activity?date=YYYY-MM-DD&page=1`（非默认域沿用 Hydro 域前缀）。日期按插件 `timeZone` 严格校验，只接受活跃度表最近一年内的日期；`page` 是正整数。响应为：

```json
{
  "available": true,
  "date": "2026-10-13",
  "timeZone": "Asia/Shanghai",
  "problems": [{ "pid": "P1000", "title": "A+B Problem", "url": "/p/P1000" }],
  "nextPage": null
}
```

- 与年度汇总共享当前域、UID、记录、比赛和作业权限筛选；查询他人要求 `PERM_VIEW_RECORD`，目标用户必须存在。
- 先按 `pid` 合并当天所有可见提交，再以题目内部 ID 升序分页；每页大小复用 `pagination.problem`。同题跨普通提交和比赛提交仍只显示一次，响应没有提交次数、代码或记录详情。
- 题目名称和链接还须通过 `ProblemModel.canViewBy`；删除题和当前无权打开的隐藏题不返回。它们可能导致某页为空但仍有 `nextPage`，客户端可继续加载；每日方格次数仍统计原来有权查看的全部记录。
- 链接通过原 `problem_detail` 路由生成。响应设为 `Cache-Control: no-store`；权限失效沿用 Hydro 的错误或登录跳转，前端显示可重试提示。只在点击日期及加载更多时查询，不写数据库。

## 同分排名与达到时间

- 先比较完整 RP，分数越高越靠前；相同 RP 按本次达到该分值的先后顺序排列，降分后重新达到会重新记录。
- RP 未变化时保留原时间。首次启用时，若分数与原数据一致，不虚构历史时间；旧用户同分并列，排在启用后才达到该分值的用户之前。旧用户分数变化后开始记录时间。
- 同一次全域重算中同时变化到同分的用户并列。并列显示竞争排名，例如 `1、1、3`。同分并列组内的分页使用数据库 `_id` 保持稳定，不作为排名依据。
- 插件自有集合 `xcaoj.rp.state` 保存 `{ domainId, uid, rp, reachedAt?, order? }`：`reachedAt` 是 MongoDB Date，`order` 是每个域持久化递增的计算序号，区分同一毫秒内的不同判题事件。未知历史的旧记录没有后两项。
- `xcaoj.rp.lock` 保存每个域的计算锁和递增序号，避免每日任务、手动重算与判题并发覆盖结果；重启后排序信息保留。
- 原 `domain.user` 的 `rp`、`rpInfo`、`rank`、`level` 继续供现有界面使用；原权限检查与分页入口保持不变。排行榜在数据库分页前按 `rp` 降序、`rank` 升序排序，首页排行采用同一顺序。

## 自然月与配置

插件配置作用域为 `xcaoj-rp`：

```yaml
xcaoj-rp:
  timeZone: Asia/Shanghai
```

统一使用该时区计算自然月，不使用每名用户各自的显示时区。窗口为左闭右开区间。例如计算时刻为北京时间 2026-10-18，new15 发布时间窗口是 `[2026-09-01 00:00:00, 2026-10-01 00:00:00)`。用户可以在这段窗口以后 AC 对应题目；筛选的是题目的发布时间。

## 发布时间

插件自有集合 `xcaoj.rp.publication`：

```text
_id:         原题目 document 的 ObjectId
domainId:    原题目所属域
docId:       原题目数字 ID
hidden:      上次观察到的隐藏状态
publishedAt: 首次公开的时间，MongoDB Date；历史时间未知时不存在此字段
```

- 公开题创建时记录发布时间；隐藏题创建时不记录，首次公开时记录。
- 修改标题、内容、难度或测试数据不刷新发布时间；再次隐藏再公开也不刷新。
- 启用前的旧题只记录当前状态，不推测历史发布时间，不将安装时间或 ObjectId 时间当作发布时间。没有可靠时间的旧题只计 best50。
- 删除题目或域时清理对应元数据；以原题目 ObjectId 为身份，复用题号不会继承已删除题目的发布时间。
- 补录真实历史时间使用管理员脚本 `xcaoj-rp-publication`，参数如下；时间格式必须是 UTC ISO 字符串，不能是未来时间：

```json
{
  "domainId": "你的实际域 ID",
  "docId": 1,
  "publishedAt": "2026-09-15T04:00:00.000Z"
}
```

补录后运行原 `rp` 脚本刷新，参数 `{}` 计算所有域，`{"domainId":"你的实际域 ID"}` 计算指定域。仅有可信发布时间时才补录。

## 安装与验证

用实际 Hydro 服务用户执行 `hydrooj addon add <此包绝对路径>`，重启 Hydro，然后运行原 `rp` 脚本重算。首次启用前备份 `domain.user` 的 `rp`、`rpInfo`、`rank`、`level`。

```text
yarn workspace @hydrooj/xcaoj-rp check
yarn workspace @hydrooj/xcaoj-rp test
yarn workspace @hydrooj/xcaoj-rp build
yarn eslint packages/xcaoj-rp --max-warnings=0
```

构建输出在忽略目录 `.cache/xcaoj-rp/index.cjs`；Hydro 直接加载 `index.ts`。

MongoDB 集成测试使用随机命名的独立临时数据库，结束后清理。加载原 Hydro RP 脚本源码建立注册入口，验证插件接管、总分、排名、并发判题、分页与卸载恢复：

```text
XCAOJ_RP_TEST_MONGO_URL=<测试 MongoDB 地址> node packages/xcaoj-rp/tests/integration.mjs
```

也可用 `XCAOJ_RP_TEST_CONFIG` 指向含 `url` 或 `uri` 的现有 Hydro JSON 配置，连接信息不会打印。集成测试与默认单元测试分开运行。

卸载插件后重启服务，并运行原 `rp` 脚本，即按 Hydro 默认规则重算。插件停用期间不记录发布事件，期间的发布时间必须通过可靠来源补录。
