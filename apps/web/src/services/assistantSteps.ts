// 两仪助手的执行步骤事件：类型与板块标签。
// 服务层在真实读取/校验/生成事件发生处发射；界面层渲染成实时清单，并随对话消息持久化。
// 标签表同时服务快照读取与模型补读，避免两处口径漂移。
import type { DataSection } from './assistantData'

/**
 * 步骤状态：running/done/failed 由服务层发射；waiting 及之后由界面在真实确认/过期事件时写入；
 * missed 表示用户要求修改但最终没有生成有效操作，如实标黄而不是全绿收尾
 */
export type AssistantStepState =
  'running' | 'done' | 'failed' | 'waiting' | 'applied' | 'partial' | 'stale' | 'discarded' | 'expired' | 'missed'

export interface AssistantStep {
  /** 同一步骤的稳定标识：重复发射按 key 原地更新（如 reply 从 running 推进到 done） */
  key: string
  label: string
  state: AssistantStepState
  detail?: string
}

/** 批量应用时的逐项真实结果；单项修改不产生 items */
export interface AssistantApplyItem {
  label: string
  ok: boolean
}

/** 修改执行结果：单项保持布尔；跨类型批量恒返回 {ok, items} */
export type AssistantApplyOutcome = boolean | { ok: boolean; items?: AssistantApplyItem[] }

/** 各资料板块在步骤清单里的中文名 */
export const SECTION_STEP_LABELS: Record<DataSection, string> = {
  plans: '本周与下周计划',
  history: '历史计划',
  training: '近期训练记录',
  food: '近期饮食记录',
  motion: '近期动作分析',
  reminders: '补剂提醒',
  weighIns: '体重记录',
  adjustments: '计划调整建议'
}
