# 归档真值（对应素材已不可恢复）

这里的 JSON 是 2026-11-26 标注的原评测素材真值，但它们的**原始视频从未入库**，本机与线上均已找不到（详见 `../README.md` 的「夹具覆盖」）。文件保留在这里是为了保留标注记录，`replay.ts` 只读 `truth/` 顶层的 `.json`，不会把它们算进覆盖率。

| 文件 | 原素材 | 状态 |
|---|---|---|
| `test_squat.json` | `data_demo/test_squat.mp4` | 已由 `mmfit-squat.json`（MM-Fit w00 第 1 组深蹲，CC BY 4.0）替代 |
| `deadlift-demo.json` | `.scratch/deadlift-demo.webm` | 已由 `deadlift-gym.json`（Pexels 20549943）替代 |
| `peso-muerto.json` | `.scratch/peso-muerto.webm` | 已由 `deadlift-home.json`（Mixkit 49436）替代 |
| `peso-muerto-sumo.json`（仍在顶层，未覆盖） | `.scratch/peso-muerto-sumo.webm` | 未恢复；无公开相扑硬拉片段，暂保留为未覆盖项 |

**不要**把这里的文件名直接改回 `truth/` 顶层——那会让门禁以为对应夹具存在并产生误导性的未覆盖/失败。替代素材必须新写一份真值（新的 `clip` 名），不要复用旧名字。