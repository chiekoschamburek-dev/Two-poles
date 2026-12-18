<template>
  <!--
    执行步骤清单：行数据全部来自服务层真实事件（读取/生成/校验）与界面层真实确认事件。
    live 模式用于发送中的实时卡片：进行中的行高亮；挂到历史消息里时全部是终态。
  -->
  <ol class="assistant-steps" :class="{ live }" role="list" aria-label="执行步骤">
    <li
      v-for="step in steps"
      :key="step.key"
      :data-state="step.state"
      :aria-current="live && step.state === 'running' ? 'step' : undefined"
    >
      <span class="step-mark" aria-hidden="true">
        <component :is="iconOf(step.state)" :size="13" :class="{ spin: step.state === 'running' }" />
      </span>
      <span class="step-label"
        >{{ step.label }}<small v-if="step.detail">{{ step.detail }}</small></span
      >
      <span class="step-state">{{ stateText[step.state] }}</span>
    </li>
  </ol>
</template>

<script setup lang="ts">
import { AlertCircle, AlertTriangle, Check, Clock, Loader2, Minus, X } from 'lucide-vue-next'
import type { Component } from 'vue'
import type { AssistantStep, AssistantStepState } from '@/services/assistantSteps'

defineProps<{ steps: AssistantStep[]; live?: boolean }>()

const stateText: Record<AssistantStepState, string> = {
  running: '进行中',
  done: '已完成',
  failed: '未通过',
  waiting: '等待确认',
  applied: '已应用',
  partial: '部分应用',
  stale: '记录已变化',
  discarded: '未应用',
  expired: '已失效',
  missed: '未生成有效操作'
}

function iconOf(state: AssistantStepState): Component {
  switch (state) {
    case 'running':
      return Loader2
    case 'done':
    case 'applied':
      return Check
    case 'failed':
      return X
    case 'partial':
    case 'stale':
      return AlertTriangle
    case 'missed':
      return AlertCircle
    case 'waiting':
    case 'expired':
      return Clock
    default:
      return Minus
  }
}
</script>

<style scoped>
.assistant-steps {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  gap: 3px;
}
.assistant-steps li {
  display: grid;
  grid-template-columns: 16px minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  padding: 3px 6px;
  border-radius: var(--radius-base);
  font-size: 12px;
  line-height: 1.45;
  color: var(--color-text-secondary);
}
.assistant-steps li[aria-current='step'] {
  background: var(--color-accent-soft);
  color: var(--color-ink);
  box-shadow: inset 2px 0 var(--color-accent);
}
.step-mark {
  display: grid;
  place-items: center;
  width: 16px;
  height: 16px;
}
.assistant-steps li[data-state='done'] .step-mark,
.assistant-steps li[data-state='applied'] .step-mark {
  color: var(--color-success);
}
.assistant-steps li[data-state='failed'] .step-mark,
.assistant-steps li[data-state='stale'] .step-mark,
.assistant-steps li[data-state='partial'] .step-mark {
  color: var(--color-danger);
}
.assistant-steps li[data-state='running'] .step-mark {
  color: var(--color-accent);
}
.assistant-steps li[data-state='waiting'] .step-mark {
  color: var(--color-caution);
}
.assistant-steps li[data-state='missed'] .step-mark {
  color: var(--color-caution);
}
.assistant-steps li[data-state='discarded'] .step-mark,
.assistant-steps li[data-state='expired'] .step-mark {
  color: var(--color-text-muted);
}
.step-label {
  min-width: 0;
  overflow-wrap: anywhere;
}
.step-label small {
  margin-left: 6px;
  font-size: 11px;
  color: var(--color-text-muted);
}
.step-state {
  white-space: nowrap;
  font-size: 11px;
  color: var(--color-text-muted);
}
.assistant-steps li[data-state='done'] .step-state,
.assistant-steps li[data-state='applied'] .step-state {
  color: var(--color-success);
}
.assistant-steps li[data-state='failed'] .step-state,
.assistant-steps li[data-state='stale'] .step-state,
.assistant-steps li[data-state='partial'] .step-state {
  color: var(--color-danger);
}
.assistant-steps li[data-state='waiting'] .step-state {
  color: var(--color-caution);
}
.assistant-steps li[data-state='missed'] .step-state {
  color: var(--color-caution);
}

@media (prefers-reduced-motion: no-preference) {
  .step-mark .spin {
    animation: assistant-step-spin 0.9s linear infinite;
  }
}
@keyframes assistant-step-spin {
  to {
    transform: rotate(360deg);
  }
}
</style>
