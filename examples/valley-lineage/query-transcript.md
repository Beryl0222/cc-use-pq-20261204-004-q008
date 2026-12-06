# 区域追查与查询核对记录（自动生成）

场景：谷口冷区 T1→T2 分裂为西/东两支（镜像同分），T3 远侧 P 片因 P1 站失联在初版资料中不可见，
T4 重现；T5 西/东两支汇合为 VM5，同时东北 N 为真实新生冷区。时刻间隔 6 小时。

## 三轮版本

| 版本 | 名称 | 资料摘要 | 区域数 | 分裂 | 汇合 | 无法确认 | 缺口桥接 | 同分边界 | 新生 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| v1 | round1-initial | 2ebf40daa215 | 15 | 1 | 1 | 1 | 1 | 1 | 1 |
| v2 | round2-recovered | d3df8ffab7e2 | 16 | 1 | 1 | 0 | 0 | 1 | 1 |
| v3 | round3-supplement | cf365139a9dc | 16 | 1 | 1 | 0 | 0 | 1 | 1 |

## 1. 从汇合末端 T5·VM5 反查历史（第三轮完整资料）

  路径 5-R2 → 4-R2 → 3-R2 → 2-R2 → 1-R2 → 0-R2
    证据: 4-R2→5-R2[merge,ov30,supported,s0.71] / 3-R2→4-R2[continue,ov22,supported,s0.86] / 2-R2→3-R2[continue,ov21,supported,s0.92] / 1-R2→2-R2[split,ov16,supported,s0.74] / 0-R2→1-R2[continue,ov16,supported,s0.66]
  路径 5-R2 → 4-R3 → 3-R3 → 2-R3 → 1-R2 → 0-R2
    证据: 4-R3→5-R2[merge,ov33,supported,s0.74] / 3-R3→4-R3[continue,ov22,supported,s0.86] / 2-R3→3-R3[continue,ov21,supported,s0.92] / 1-R2→2-R3[split,ov16,supported,s0.74] / 0-R2→1-R2[continue,ov16,supported,s0.66]

**重叠量解释（汇合审计）**：汇合区 5-R2 共 92 格；与 2 个来源的重叠并集 63 格（重叠量是格点证据而非新增面积），其中可沿分裂前轨迹追溯到原区域的部分按原来源只计一次（来源：2-R2 3 格、1-R2 6 格、3-R2 4 格、4-R2 20 格、4-R3 23 格、3-R3 4 格、2-R3 3 格）；被多条入边重复声称 0 格；汇合时新进入冷区 29 格。

## 2. 从原区起点 T0·V0 正查来路（第三轮完整资料）

  路径 0-R2 → 1-R2 → 2-R2 → 3-R2 → 4-R2 → 5-R2
    证据: 0-R2→1-R2[continue,ov16,supported,s0.66] / 1-R2→2-R2[split,ov16,supported,s0.74] / 2-R2→3-R2[continue,ov21,supported,s0.92] / 3-R2→4-R2[continue,ov22,supported,s0.86] / 4-R2→5-R2[merge,ov30,supported,s0.71]
  路径 0-R2 → 1-R2 → 2-R3 → 3-R3 → 4-R3 → 5-R2
    证据: 0-R2→1-R2[continue,ov16,supported,s0.66] / 1-R2→2-R3[split,ov16,supported,s0.74] / 2-R3→3-R3[continue,ov21,supported,s0.92] / 3-R3→4-R3[continue,ov22,supported,s0.86] / 4-R3→5-R2[merge,ov33,supported,s0.74]

## 3. 远侧 P 片：初版从 T4 反查遭遇证据缺口

  路径 4-R1 → 2-R1 → 1-R1 → 0-R1
    证据: 2-R1→4-R1[unconfirmed,ov23,strong,s0.99] / 1-R1→2-R1[continue,ov23,strong,s0.99] / 0-R1→1-R1[continue,ov16,supported,s0.89]

缺口桥接 2:2-R1->4-R1：score=0.988，重叠格 23，质心位移 0.0km（闸门 24km），缺测站点 [P1]，缺测帧足迹状态 {"unsupported":23}。
结论：T3 只是测站失联造成的覆盖缺口，不能证明 P 冷区消失；关联判为“无法确认”，等待补测。

## 4. 补入 P1 的 T3 实测后（第二轮），同一查询得到连续链

  路径 4-R1 → 3-R1 → 2-R1 → 1-R1 → 0-R1
    证据: 3-R1→4-R1[continue,ov22,supported,s0.95] / 2-R1→3-R1[continue,ov22,supported,s0.95] / 1-R1→2-R1[continue,ov23,strong,s0.99] / 0-R1→1-R1[continue,ov16,supported,s0.89]
- 重判：资料摘要变化：2ebf40daa215 → d3df8ffab7e2（补入实测后重新判定）
- 重判：补入缺测帧实测后，旧版“无法确认”桥接被 2 段相邻证据链取代（2-R1→3-R1/continue，3-R1→4-R1/continue）

## 5. T1 谷口区查询：两条同分来路与最优匹配枚举

1-R2（2026-12-04T06:00:00Z，69 格）：来路中包含分裂；来路中包含后续汇合；存在同分最优匹配，答案不唯一。
- 边界 2026-12-04T06:00:00Z→2026-12-04T12:00:00Z：最优总分 1.7311，共 2 个同分解：
  - 匹配 1-R1→2-R1，1-R2→2-R2（score=1.7311）
  - 匹配 1-R1→2-R1，1-R2→2-R3（score=1.7311）
两条分裂关联的证据分量：
- 1:1-R2->2-R2：score=0.7432 parts={"overlap":0.762,"edge":1,"position":0.284,"station":1,"certainty":0.563} 重叠格=16 共边=51 位移=17.2km 共同支持站=[FORK,VNW,W1,W2,W3,W4,W5]
- 1:1-R2->2-R3：score=0.7432 parts={"overlap":0.762,"edge":1,"position":0.284,"station":1,"certainty":0.563} 重叠格=16 共边=51 位移=17.2km 共同支持站=[E1,E2,E3,E4,E5,FORK,VNE]

## 6. 真实新生 N（T5）查询：无祖先、无被邻近合并

5-R3（2026-12-05T06:00:00Z，11 格）：该区域在本序列中为真实新生（无任何更早格点来路）。
N 区域 5-R3：11 格全部 confirmed，出生审计 [{"timeIndex":5,"regionId":"5-R3","newCells":11,"inheritedCells":0}]。

## 7. 自动验收核对

| 编号 | 核对项 | 结果 | 说明 |
| --- | --- | --- | --- |
| times-six | 六个 6 小时间隔时刻齐全 | PASS | 2026-12-04T00:00:00Z ／ 2026-12-04T06:00:00Z ／ 2026-12-04T12:00:00Z ／ 2026-12-04T18:00:00Z ／ 2026-12-05T00:00:00Z ／ 2026-12-05T06:00:00Z |
| split-detected | T1→T2 谷口冷区被判为分裂（两支都进入规范图） | PASS | T1V=1-R2；T2 西=2-R2 东=2-R3；分裂事件：区域 1-R2 在该时段一分为二（2-R2 重叠 16 格，2-R3 重叠 16 格）；两支都有格点/边缘证据，按分裂分别追查，不能把任一支当作原区的唯一延续。 |
| split-tie-not-unique | 分裂两支边缘/位置证据同分，最优匹配枚举保留两个同分解 | PASS | 两支分数 0.743241 / 0.743241（重叠 16/16，共边 51/51）；最优匹配数=2，不同去向组合=2 |
| query-shows-alternatives | 从 T1 谷口区查询可见两支并列去向且标记不唯一 | PASS | 候选去向 2-R2、2-R3；解释：1-R2（2026-12-04T06:00:00Z，69 格）：来路中包含分裂；来路中包含后续汇合；存在同分最优匹配，答案不唯一。；提示：时段 2026-12-04T06:00:00Z→2026-12-04T12:00:00Z 存在 2 个总分相同的最优匹配，不能把其中任意一个当作唯一答案 |
| gap-unconfirmed-v1 | 初版 T3 测站失联：P 片缺席，T2→T4 为无法确认桥接而非消失+新生 | PASS | T3 映射到 P 的区域=无；桥接 2:2-R1->4-R1，缺站 [P1]；缺测帧足迹状态 {"unsupported":23} |
| other-side-independent | 远侧 P 与谷口 V/新生 N 全程无关联边、无格点重叠 | PASS | 跨角色边 0 条；同刻共享格点 0 个 |
| merge-detected-and-ledger | T4→T5 两支汇合；重叠并集去重、重复声称=0、新格点单列 | PASS | 汇合区 5-R2 共 92 格；与 2 个来源的重叠并集 63 格（重叠量是格点证据而非新增面积），其中可沿分裂前轨迹追溯到原区域的部分按原来源只计一次（来源：2-R2 3 格、1-R2 6 格、3-R1 4 格、4-R2 20 格、4-R3 23 格、3-R2 4 格、2-R3 3 格）；被多条入边重复声称 0 格；汇合时新进入冷区 29 格。 |
| split-merge-one-component | 分裂再汇合的全部区域属于同一条来路分量 | PASS | 分量 C2 含 9 个区域；角色区域 9 个；遗漏 []；kinds=[continue,merge,split] |
| only-true-new-zone-is-birth | 多次补测前的初版中，唯一新生是 T5 东北 N；分裂支/汇合区/重现 P 均不记出生 | PASS | 出生区域 [5-R3]，角色 [N]；N=5-R3，11 格全 confirmed |
| new-zone-not-merged-by-proximity | 真实新生 N 不与近侧冷区合并；距离/移动闸门外的候选一律不选 | PASS | 4:4-R3->5-R3 score=0.136 feasible=false ov=0 edge=0 cd=26.5 selected=false；4:4-R1->5-R3 score=0.134 feasible=false ov=0 edge=0 cd=41.4 selected=false；4:4-R2->5-R3 score=0.118 feasible=false ov=0 edge=0 cd=56.0 selected=false |
| trace-from-merge-endpoint | 从 T5 汇合区反查可经两支追溯到 T0 原区，含分裂与汇合 | PASS | 5-R2→4-R2→3-R1→2-R2→1-R2→0-R2 [merge/continue/continue/split/continue]   5-R2→4-R3→3-R2→2-R3→1-R2→0-R2 [merge/continue/continue/split/continue] |
| trace-from-origin-endpoint | 从 T0 原区正查可见分裂两支并在 T5 汇合 | PASS | 0-R2→1-R2→2-R2→3-R1→4-R2→5-R2 [continue/split/continue/continue/merge]   0-R2→1-R2→2-R3→3-R2→4-R3→5-R2 [continue/split/continue/continue/merge] |
| trace-p-gap-evidence | 从 T4 重现的 P 反查得到跨 T3 缺测的无法确认跳边及缺口站点 | PASS | 4-R1→2-R1→1-R1→0-R1 该区域牵涉跨缺测桥接边 2:2-R1->4-R1，关联为无法确认，需补入缺测时刻实测后重判 |
| v2-gap-reassessed | 第二轮补测后 P 链经 T3 P3 连续，旧缺口桥接被重新判定 | PASS | 补入缺测帧实测后，旧版“无法确认”桥接被 2 段相邻证据链取代（2-R1→3-R1/continue，3-R1→4-R1/continue） |
| v3-supplement-strengthens | 第三轮补入 PX 后 P 链支持站与确认格增多，重判差异可追溯 | PASS | T3 P 确认格 15→32，区域格 22→40；含 PX 新增支持的关联变化 5 条 |
| deterministic-rerun | 相同资料/模型/选项可重跑且结果逐字段一致 | PASS | 重复追查报告完全一致 |
| map-renderable | 多时次合成图 SVG/PNG 均可由报告重渲染 | PASS | svg 833129 字符；png 20328 字节，签名合法=true |
| store-three-versions | 运行存储保留三轮独立版本与摘要 | PASS | round1-initial(96543ed98688,adc552c5), round2-recovered(9890a8679923,9c7a4e61), round3-supplement(fac843511a73,6880c883) |
| store-old-version-intact | 旧版 round1 重新加载后仍保留缺测桥接结论 | PASS | round1 gapBridges=1，ambiguous=1 |
