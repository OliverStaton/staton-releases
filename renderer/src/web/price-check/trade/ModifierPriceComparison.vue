<template>
  <section class="mb-3 rounded bg-gray-900 px-3 py-2" aria-live="polite">
    <div class="flex items-start justify-between gap-2">
      <strong class="min-w-0"><item-modifier-text :text="plan.label" :roll="plan.roll" /></strong>
      <button type="button" :aria-label="t('Close')" @click="emit('close')">
        <i class="fas fa-times" aria-hidden="true" />
      </button>
    </div>
    <p v-if="error" role="status" class="text-orange-200">{{ t('filters.compare_failed') }}</p>
    <p v-else-if="!result" role="status">{{ t('filters.compare_loading') }}</p>
    <template v-else>
      <dl class="mt-1 grid grid-cols-2 gap-x-3">
        <template v-for="[label, sample] in samples" :key="label">
          <dt>{{ t(label) }}</dt>
          <dd>{{ sample.median == null ? t('filters.compare_no_prices')
            : t('filters.compare_sample_price', [number.format(sample.median), sample.count]) }}</dd>
        </template>
      </dl>
      <p class="mt-1 text-sm text-gray-400">{{ t('filters.compare_sample_note') }}</p>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { AppConfig } from '@/web/Config'
import { usePoeninja } from '@/web/background/Prices'
import ItemModifierText from '@/web/ui/ItemModifierText.vue'
import { compareModifierListings, type ModifierComparisonPlan } from './modifier-price-comparison'

const { t } = useI18n()
const props = defineProps<{ plan: ModifierComparisonPlan }>()
const emit = defineEmits<{ (event: 'close'): void }>()
const { xchgRate } = usePoeninja()
const result = shallowRef<Awaited<ReturnType<typeof compareModifierListings>>>()
const error = shallowRef(false)
const number = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 })
const samples = computed(() => result.value ? [
  ['filters.compare_with', result.value.withFilter],
  ['filters.compare_without', result.value.withoutFilter]
] as const : [])

watch(() => props.plan, async (plan, _, onCleanup) => {
  let active = true
  onCleanup(() => { active = false })
  result.value = undefined
  error.value = false
  try {
    const compared = await compareModifierListings(plan, AppConfig().accountName, xchgRate.value, () => active)
    if (active) result.value = compared
  } catch {
    if (active) error.value = true
  }
}, { immediate: true })
</script>
