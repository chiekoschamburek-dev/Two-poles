<template>
  <dl class="metric-cards">
    <div v-for="card in cards" :key="card.id" class="metric-card">
      <dt>{{ card.title }}</dt>
      <dd class="metric-value">
        {{ card.value }}<span v-if="card.unit"> {{ card.unit }}</span>
      </dd>
      <dd v-if="card.description" class="metric-description">{{ card.description }}</dd>
    </div>
  </dl>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { configForAction } from '@/services/motionConfig'
import type { AnalysisAction, MotionAnalysisMetric } from '@/types/domain'

const props = defineProps<{
  metrics: MotionAnalysisMetric[]
  action: AnalysisAction
  primaryJoint?: 'knee' | 'hip'
}>()

type Explanation = { title: string; description?: string }
const explanations: Record<string, Explanation> = {
  'metric-gait-cycles': { title: '完整步态周期', description: '左右脚各迈一步算一个周期。' },
  'metric-contact-time': { title: '每步脚着地多久', description: '根据脚踝接近地面的时段估算。' },
  'metric-contact-diff': { title: '左右脚的着地时间差', description: '比较两只脚平均各着地多久。' },
  'metric-vertical': { title: '髋部上下起伏', description: '用躯干长度作参照，估计髋部最高与最低位置的距离。' },
  'metric-shoulder-diff': { title: '左右肩相差多高', description: '用画面高度作参照，测量两侧肩膀的高度差。' },
  'metric-hip-diff': { title: '左右髋相差多高', description: '用画面高度作参照，测量两侧髋部的高度差。' },
  'metric-bottom-hold': { title: '平均在最低点附近停多久' },
  'metric-bottom-trunk': { title: '最低点上身倾斜多少', description: '角度越大，上身越偏离竖直方向。' },
  'metric-knee-asymmetry': { title: '左右膝盖弯曲的角度差' },
  'metric-rom-spread': { title: '每次蹲下深度的差别', description: '比较各次最低点的膝角，取最大值和最小值之差。' },
  'metric-tempo-spread': { title: '下蹲用时的最大差别', description: '用最慢一次的下蹲用时减去最快一次。' },
  'metric-elbow-rom': { title: '每次手肘平均弯伸多少', description: '比较手肘弯曲与回位时的角度。' },
  'metric-bottom-elbow': { title: '弯举最高点的平均肘角' },
  'metric-elbow-asymmetry': { title: '左右手肘弯曲的角度差' },
  'metric-body-alignment': { title: '肩、髋、踝的对齐程度', description: '三点越接近一条直线，角度越接近 180°。' },
  'metric-hip-sag': { title: '髋部偏离肩与脚踝连线的幅度' },
  'metric-sway': { title: '髋部左右晃动幅度' },
  'kin-linear-peak-velocity': {
    title: '髋部上下移动最快时',
    description: '用躯干长度作尺子，描述髋部在画面里上下移动有多快。'
  },
  'kin-linear-peak-acceleration': {
    title: '髋部上下移动的速度变化',
    description: '这个值描述上下移动的速度每秒最多会改变多少。'
  }
}

const cards = computed(() => {
  const body = (props.primaryJoint ?? (props.action === 'deadlift' ? 'hip' : 'knee')) === 'hip' ? '髋部' : '膝盖'
  const phase = configForAction(props.action)?.phaseText ?? { down: '下蹲', up: '起身' }
  const byAction: Record<string, Explanation> = {
    'metric-eccentric': { title: '平均' + phase.down + '用时' },
    'kin-peak-angular-velocity': {
      title: body + '弯伸最快时',
      description: '整段动作里，' + body + '弯曲或伸直的最高速度。'
    },
    'kin-peak-angular-acceleration': {
      title: body + '弯伸速度的最大变化',
      description: '°/秒² 表示弯伸速度每秒的变化量。这里取变化最快的瞬间。'
    },
    'kin-eccentric-peak-angular-velocity': { title: phase.down + '最快时' },
    'kin-concentric-peak-angular-velocity': { title: phase.up + '最快时' },
    'kin-rep-peak-first': { title: '首次' + phase.up + '的最快速度' },
    'kin-rep-peak-last': { title: '末次' + phase.up + '的最快速度' },
    'kin-rep-peak-change': {
      title: '末次比首次' + phase.up + '快慢',
      description: '用首次和末次可测动作的最快速度做比较。'
    }
  }
  return props.metrics.map(metric => {
    const copy = byAction[metric.id] ?? explanations[metric.id] ?? { title: metric.label }
    if (metric.value === '—') return { id: metric.id, ...copy, value: '未测得', unit: '' }
    if (metric.id === 'metric-vertical' && typeof metric.value === 'number') {
      return { id: metric.id, ...copy, value: Math.round(metric.value * 100) + '%', unit: '的躯干长度' }
    }
    const unit = metric.unit?.replace('/s', '/秒') ?? ''
    const value =
      metric.id === 'kin-rep-peak-change' && typeof metric.value === 'number' && metric.value > 0
        ? '+' + metric.value
        : metric.value
    return { id: metric.id, ...copy, value, unit }
  })
})
</script>

<style scoped>
.metric-cards {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
  gap: 10px;
  margin: 0;
}
.metric-card {
  padding: 12px;
  border-radius: var(--radius-md);
  background: var(--color-neutral-soft);
}
.metric-card dt {
  color: var(--color-text-secondary);
  font-size: 14px;
  font-weight: 650;
}
.metric-value {
  margin: 6px 0 0;
  font-family: var(--font-num);
  font-size: 18px;
  font-weight: 700;
}
.metric-value span {
  color: var(--color-text-secondary);
  font-size: 12px;
  font-weight: 500;
}
.metric-description {
  margin: 5px 0 0;
  color: var(--color-text-secondary);
  font-size: 13px;
  line-height: 1.45;
}
</style>
