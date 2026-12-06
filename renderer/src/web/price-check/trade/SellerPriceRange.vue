<template>
  <div v-if="ranges.length" class="mb-2 rounded bg-gray-900 px-2 py-1 text-sm" aria-live="polite"
    :title="t('trade_result.seller_range_hint')">
    <p v-for="range of ranges" :key="range.currency" class="flex items-baseline flex-wrap gap-x-1">
      <strong class="text-orange-200">{{ range.approximate ? '≈' : '' }}{{ display(range) }}
        {{ t(`trade_result.range_currency_${range.currency}`) }}</strong>
      <span v-if="perItem" class="text-gray-400">{{ t('trade_result.range_per_item') }}</span>
      <span class="text-gray-400">· {{ t('trade_result.range_sellers', range.sellers) }}</span>
    </p>
  </div>
</template>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import type { SellerPriceRange } from './seller-prices'

defineProps<{ ranges: SellerPriceRange[], perItem?: boolean }>()
const { t } = useI18n()
const number = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 })

function display (range: SellerPriceRange) {
  const low = number.format(range.low)
  const high = number.format(range.high)
  return low === high ? low : low + '–' + high
}
</script>
