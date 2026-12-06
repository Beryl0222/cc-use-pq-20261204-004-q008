# 谷口冷区 lineage 合成场景产物

本目录由 `npm run lineage:demo`（等价于 `node dist/src/lineage/demo.js`）确定性生成，
可随时删除后重跑重建。所有数据为合成值，坐标与既有站点插值控制台使用同一投影平面（公里）。

## 剧情与核对要点

六个时刻、每 6 小时一图（2026-12-04T00Z 至 2026-12-05T06Z）：

1. **谷口 V 链（分裂再汇合）**：T0 单一冷团 V0；T1 为进入分叉谷口的 Y 形区 V1；
   T2 分裂为镜像的西支 VW2 与东支 VE2——两支格点重叠、共边、位移与共同支持站数完全对称，
   评分同为 0.7432，最优一一匹配有两个同分解（系统保留两个答案，规范图判 `split`）；
   T3/T4 两支北移并持续 `continue`；T5 经冷桥重新汇合为 VM5（`merge`）。
   汇合审计：与两支重叠并集 63 格、重复声称 0 格、新进入 29 格；整条链是同一个来路连通分量，
   原区域部分只记账一次。
2. **远侧 P 片（中途缺站）**：P 盆地仅有 P1/P2/P3 三站在插值半径内。初版资料 v1 中
   P1 在 T3 失联（`quality:"missing"`），T3 足迹格点全部失去 ≥3 邻站支持，图上无 P；
   T4 P1 恢复、P 在同一位置重现。v1 只给出 T2→T4 的跨缺测 `unconfirmed` 桥接
   （缺测帧足迹状态 `{"unsupported":23}`，缺站 P1），不判消失/新生。
   v2 补入 P1 的 T3 logger 实测后，P3 在 T3 出现，缺口被两段相邻 `continue` 取代；
   v3 再补加密站 PX 全序列，T3 P 确认格 15→32、支持站增加 PX，旧两轮目录原样保留。
3. **真实新生 N**：T5 东北高原 N1/N2/N3 站此前偏暖、T5 骤冷，出现 11 个全部 confirmed
   的冷格；与最近的 VE4 质心距离 26.5km（超出 24km 移动闸门），所有候选 `feasible:false`
   或无实质证据，N 作为独立分量 `birth`，不被邻近合并。

## 文件

- `data/valley-lineage-v1-initial.json` / `-v2-recovered.json` / `-v3-supplement.json`：三轮资料（同一站点模型，补测增量）。
- `data/lineage-profile.json`、`data/lineage-options.json`：插值模型与追查选项（冷阈值 5℃、z=1、最少 3 格、移动闸门 24km、四邻接）。
- `data/scenario-truth.json`：设计的角色格集（仅供验收按重叠核对，引擎不读取它做判定）。
- `runs/round1-initial/`、`runs/round2-recovered/`、`runs/round3-supplement/`：版本化运行，
  各含 `lineage.json`（完整报告：帧/区域/关联证据/最优匹配/图/台账）、输入快照、`manifest.json`、
  `composite.svg`、`composite.png`；`runs/index.json` 为版本索引。
- `composite-lineage.svg` / `.png`：多时次合成图（以第三轮完整证据为底图，叠加初版 T3 缺站 ghost 与标记）。
- `query-transcript.md`：双向追溯、同分匹配、缺口证据与重叠量解释的核对记录。
- `verification.json`：19 项自动核对结果（全部 PASS）与跨轮重判记录。

## 手动查询示例

```
node ../../dist/src/cli.js lineage-list --store runs
node ../../dist/src/cli.js lineage-query --store runs --name round1-initial \
  --time 2026-12-04T06:00:00Z --region 1-R2
node ../../dist/src/cli.js lineage-reassess --store runs --old round1-initial --new round2-recovered
node ../../dist/src/cli.js lineage-show --store runs --name round3-supplement --section ledger
```

（在仓库根目录执行时把 `../../dist` 换为 `dist`。）
