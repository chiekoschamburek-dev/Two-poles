# 记录与补剂

## 数据存在哪里

[Pinia 主状态](../apps/web/src/stores/app.ts) 持有当前页面共享的数据。`init` 从本机读回记录，业务函数修改状态后调用 `persistState`。刷新页面后再次读取，历史记录仍然可用。

| 数据 | 保存方式 | 相关文件 |
| --- | --- | --- |
| 档案、训练、餐食、补剂、体重、计划、分析摘要 | localStorage 分项保存 JSON | [storage.ts](../apps/web/src/services/storage.ts) |
| 餐食原图和可选的动作序列 | IndexedDB，主记录保留引用 | [mealPhotos.ts](../apps/web/src/services/mealPhotos.ts)、[motionSeries.ts](../apps/web/src/services/motionSeries.ts) |
| 助手对话和偏好 | 浏览器本机单独保存 | [assistantChat.ts](../apps/web/src/services/assistantChat.ts) |
| 手动迁移记录 | JSON 导出、校验、预览和合并或覆盖 | [backup.ts](../apps/web/src/services/backup.ts) |

localStorage 按键写入，多个键之间没有数据库事务。保存前记录各键的旧值，一旦写入失败便尝试恢复并提示用户。浏览器清除站点数据会移除本地内容。JSON 备份不包含模型密钥、聊天记录、IndexedDB 原图或逐帧动作序列。CSV 用于表格查看，恢复记录使用 JSON。

## 如何从记录得到报告

1. 在 [饮食页](../apps/web/src/views/MealsView.vue) 新增餐食，条目可来自手工输入或识别结果。确认食物类别、份量和单位后保存。
2. `addMeal` 创建唯一编号，[mealRules.ts](../apps/web/src/services/mealRules.ts) 根据类别等信息生成结构反馈。[foodComposition.ts](../apps/web/src/services/foodComposition.ts) 提供参考值和单位换算。缺失份量时标记不完整。
3. 训练记录由 `addSession` 保存，反馈用 `applyFeedback` 写回。计划调整保留旧版本。体重按日期保存，同日再次录入更新当天数据。
4. [周报](../apps/web/src/views/WeekReport.vue) 调用 [weekRules.ts](../apps/web/src/services/weekRules.ts) 汇总本地记录。覆盖率依据实际计划日，缺少记录不代表完成了零次训练。

## 补剂提醒如何触发

[补剂页](../apps/web/src/views/SupplementsView.vue) 和助手共用 [提醒逻辑](../apps/web/src/composables/useSupplementReminders.ts)。创建或编辑时，校验提醒名称和 24 小时制的时间，去重并排序后交给 `writeSupplements`。暂停保留记录，删除移除记录。

页面外壳启动一个调度器。每 15 秒以及页面重新可见时，检查当天提醒时刻是否落在上次检查之后、本次检查时刻之前或正好等于本次检查时刻。当天触发过的编号与时间保存在集合中并写入本机，用于去重。前台显示站内提示，后台在权限允许时尝试发送浏览器通知。提醒只说明到了设置的时间，无法判断用户是否实际服用。

本项目保留响应式页面和浏览器安装入口。操作系统冻结页面、撤销权限或关闭浏览器都可能中断通知。
