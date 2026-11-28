# 归档真值（对应素材已不可恢复）

这里的 JSON 是 2026-11-26 标注的原评测素材真值，但它们的**原始视频没有入库**，本机也找不到。`replay.ts` 只读 `truth/` 顶层的 `.json`，不会把这里的文件算进覆盖率。

2026-11-28 更新：原 7 条里 6 条已在 Wikimedia Commons 找回（见 `../README.md`「原素材找回」），
`deadlift-demo`、`peso-muerto`、`peso-muerto-sumo` 已移回顶层。这里只剩 `test_squat`：

| 文件 | 原素材 | 状态 |
|---|---|---|
| `test_squat.json` | `data_demo/test_squat.mp4`（竖屏 9.93s，4 次浅蹲） | 原件未找到（Commons 无对应文件）；已由 `mmfit-squat.json`（MM-Fit w00 第 1 组深蹲，CC BY 4.0）替代 |

**不要**把这里的文件名直接改回 `truth/` 顶层——那会让门禁以为对应夹具存在并产生误导性的未覆盖/失败。替代素材必须新写一份真值（新的 `clip` 名），不要复用旧名字。