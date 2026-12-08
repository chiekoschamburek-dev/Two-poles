<template>
  <BaseCard class="motion-interpretation">
    <h2>动作分析</h2>
    <p v-if="!observations.length" class="evidence">这段视频可对照的关键帧不足，暂时无法判断动作前后的变化。</p>
    <section v-for="item in observations" :key="item.title" class="observation">
      <h3>{{ item.title }}</h3>
      <p class="evidence">{{ item.evidence }}</p>
      <p v-if="item.nextStep">{{ item.nextStep }}</p>
      <div v-if="canReplay && item.targets.length" class="evidence-actions">
        <BaseButton
          v-for="target in item.targets"
          :key="target.timeMs"
          type="button"
          size="sm"
          variant="ghost"
          @click="$emit('review', target)"
          >{{ target.label }}</BaseButton
        >
      </div>
    </section>
  </BaseCard>
</template>

<script setup lang="ts">
import BaseButton from '@/components/common/BaseButton.vue'
import BaseCard from '@/components/common/BaseCard.vue'
import type { MotionObservation } from '@/services/motion-engine/evidence/motionInterpretation'
import type { MotionReviewTarget } from '@/services/motion-engine/evidence/measurementReplay'

defineProps<{ observations: MotionObservation[]; canReplay: boolean }>()
defineEmits<{ review: [target: MotionReviewTarget] }>()
</script>

<style scoped>
.motion-interpretation {
  display: grid;
  gap: 14px;
}
h2 {
  font-size: 18px;
}
h3 {
  font-size: 16px;
}
h2,
h3,
p {
  margin: 0;
}
.observation {
  display: grid;
  gap: 6px;
  overflow-wrap: anywhere;
}
.observation + .observation {
  padding-top: 14px;
  border-top: 1px solid var(--color-border);
}
.evidence {
  color: var(--color-text-secondary);
}
.evidence-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 4px;
}
</style>
