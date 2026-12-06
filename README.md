
# 站点温度插值与冷空气过程复核台

根据稀疏的离线温度采集生成带估计标准差的格网，并保留操作员可复查的站点证据。坐标使用同一投影平面及公里单位。海拔以米记录，温度使用摄氏度。合成验收只演示计算流程。

## 启动

使用 Node.js 22 或更新版本，按锁文件安装编译依赖。

    npm ci
    npm run build
    npm start

测试使用 npm test，端到端验收使用 npm run acceptance。编译后用 node dist/src/cli.js 调用各命令。

输入 JSON 有 id、stations、observations 和 grid。站点包含 id、x、y、elevation、zone 及代表观测方差的 noise。读数包含 station、time、temperature 以及可选 quality。quality 可为 normal、estimated、missing。无读数填 null，估测读数保留但使用较大观测方差。时间是精确到秒的 UTC 字符串。grid 包含 x、y、rows、columns、dx、dy，terrain 按行填写格点海拔，null 代表地形外。每个格点是从左下坐标和给定间距展开的采样位置。

模型 JSON 有 id、rangeKm、crossRangeKm、azimuthDegrees、sill、nugget、lapsePerKm、horizonKm、neighbors、minNeighbors 和 maxStdDev。方位角从 x 轴转向 y 轴。选择邻站按平面距离，使用方向相关的局部 Matérn 核。标准差表示对潜在温度的估计，留出核查另计测量方差。变化区间保守地相加两个时刻的边际标准差，不能当成已估计跨时刻协方差。色标由使用者根据实际业务选择。

## 操作

- surface 生成某时刻的格网，支持设置分块、因子缓存和文件输出。explain 显示单点的贡献、海拔校正和不确定性。
- coverage 检查邻站的角度覆盖，sensitivity 检查逐站移除后的变化，altitude 扫描海拔和给定校正范围。
- validate 可以留站或留整个站区，估测行不会用作核查真值。compare 以共同可比站点比较模型。calibrate 分离拟合与核查时刻，报告覆盖及区间尺度；不会改写模型。
- changes 和 timeline 对照同一配置下连续时刻，区分确认变化、可能变化、平静和无支持格。transect 读取路线拐点数组并显示连续有证据的温度梯度。surveillance 观察单站反复偏离，保留缺测和断点。
- variogram 给出方向距离箱中的原始半方差、噪声修正值及理论值。inventory 和 subset 可调查或另存所选采集。compare-surfaces 比较相同时刻不同配置和参与站点。
- save、list、show、crop、stats、contributors、audit 按编号管理报告。归档以内容地址保存经校验的格网，同一语义结果可重用。recover 仅在确认原写进程退出且全部报告可读后清理遗留写锁。

直接运行帮助可以查看命令选项。运行不读取网络数据。

## 区域来路追查（lineage）

值班台每 6 小时一张降温区图。`lineage` 子系统在既有站点插值表面之上，对连续时刻的冷区做**可复查的来路追查**，回答“这片区域从哪里来、到哪里去”，而不是只罗列相邻两图的面积。

关系分类只有四类判定加两个生命周期端点：

- `continue` 继续：相邻时刻 1→1，有格点重叠或共边/共同站点证据；
- `split` 分裂：一个区域在一个时段有两个及以上有证据的去向（如谷口冷区一分为二，两支都保留）；
- `merge` 合并：两个及以上区域汇入同一区域（如分裂后在谷中汇合）；
- `unconfirmed` 无法确认：中间帧缺测、站点失联或证据只够“可能降温”，只建带缺口说明的桥接，**不得据此判定冷区消失或新生**；
- 另有 `birth` 真实新生（无任何更早格点来路）与 `death` 消失（窗口内无去向且无缺口解释）。

判定规则与证据口径：

1. 冷区掩膜来自 `surface` 的温度与标准差：估计温度 ≤ `--cold`（默认 5℃）入掩膜；`value + z·deviation ≤ 阈值` 且表面状态为 estimated 的格点记 `confirmed`，其余记 `possible`。possible 格保留在区域内但会降低关联确定性，不能单独支撑确定性传递。
2. 每条候选关联输出可解释分量：**重叠格点** `overlapIndices`（实际共同为冷的格）、**共边对数**（边缘证据）、**质心位移/移动闸门**、**共同格点支持站**（同一重叠格在两个时刻都参与插值的站点，区别于仅并集相交的站点）、确认格比例；综合分是这些分量的固定权重和（权重和为 1，可在选项中调整）。
3. 值班员给出的 `--move`（默认 20km/时段，合成场景用 24km）只是位置可行性闸门：质心位移超限的关联标 `feasible:false`。**距离近本身不构成合并**——没有重叠、共边或同格站点支持的 proximity-only 候选不会进入规范图，只在查询中作为弱候选列出。
4. 一个时段内枚举全部最优**一一匹配**（允许不匹配）。若存在多个总分相同的最优匹配（镜像分裂是典型情形），报告 `ambiguous:true` 并返回全部同分解；查询任一区域都会列出并列去向，不会把任意同分匹配按编号顺序解释成唯一答案。分裂/合并的多连关系由规范图另行表达。
5. 格点台账按固定网格下标记每条格点轨迹与汇合审计：汇合时各来源重叠集的并集、被多条边重复声称的格数（同一时刻不同区域应为 0）、汇合时新进入的格数；分裂后再汇合时，原区域的同一部分沿同一条连通分量记账一次，不会在两支或汇合区重复记为新生。规范图的无向连通分量把“分裂—汇合”整条链算作一条来路，互不关联的另一侧（如缺站的远侧冷片）是独立分量。
6. 中间帧因站点缺测导致足迹格点失去支持时，会建立跨帧 `unconfirmed` 桥接，记录缺测站点与缺测帧足迹状态；补入后续实测后重新运行即得到新的版本结论（如缺口桥接被两段相邻 `continue` 取代）。

版本化与查询命令（产物写入 `--store` 目录，每个 `--name` 一个不可变运行目录，含 `lineage.json`、输入资料/模型快照、`manifest.json` 与合成图；同名同输入重复运行幂等，同名异内容需 `--force`）：

```
npm run build
node dist/src/cli.js lineage-track   --data DATA.json --profile MODEL.json --store runs --name round1 [--move 24 --cold 5 --z 1 --minimum 3 --diagonal 0]
node dist/src/cli.js lineage-list    --store runs
node dist/src/cli.js lineage-show    --store runs --name round1 [--section summary|graph|ledger|all]
node dist/src/cli.js lineage-query   --store runs --name round1 --time 2026-12-04T06:00:00Z --region 1-R2
node dist/src/cli.js lineage-query   --store runs --name round1 --time ... --x 35 --y 30     # 或 --cell 偏移
node dist/src/cli.js lineage-map     --store runs --name round1 [--svg out.svg --png out.png]
node dist/src/cli.js lineage-reassess --store runs --old round1 --new round2
```

`lineage-query` 返回该区域的完整反向/正向路径、全部 incident 候选（含未选中与同分替代）、所在边界的最优匹配枚举和中文解释；`lineage-reassess` 按格点重叠跨版本匹配区域，给出关系/等级/分数变化、新增支持站与缺口解决记录。

可重跑的合成值班场景（确定性数据，无随机数）：

```
npm run lineage:demo
```

该命令在 `examples/valley-lineage/` 下生成三轮资料（`data/`：初版 P1 于 T3 缺测、补回 P1 实测的 v2、再补加密站 PX 的 v3）、三个版本运行（`runs/`）、多时次合成图 `composite-lineage.svg/.png`（六面板 + 分裂橙弧/汇合绿弧/缺测琥珀桥/新生紫星/同分提示）、`query-transcript.md`（从 T5 汇合端与 T0 起点双向追溯、缺口证据、重叠量解释、同分匹配）和 `verification.json`（19 项自动核对，全部 PASS）。场景剧情即题述三类情形：谷口冷区分裂为镜像两支且两支证据同分、T5 汇合；远侧 P 片 T3 因测站失联不可见、T4 重现（初版判无法确认，补测后连续）；T5 东北 N 为真实新生冷区且不被邻近合并。测试 `npm test` 中的 `tests/lineage.test.ts` 与 `tests/lineage-scenario.test.ts` 覆盖闸门、同分枚举、分类、台账、存储版本、CLI 与整条叙事。
