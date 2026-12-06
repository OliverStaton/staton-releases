<template>
  <div v-if="tags.length" class="flex flex-wrap items-center gap-1 text-xs leading-none">
    <span v-for="tag of tags" :key="tag.label + ':' + tag.tier"
      :class="$style[tag.type]"
    >{{ t(tag.label, [tag.tier]) }}</span>
  </div>
</template>

<script lang="ts">
import { defineComponent, PropType, computed } from 'vue'
import { useI18n } from 'vue-i18n'
import type { StatFilter } from './interfaces'

export default defineComponent({
  props: {
    filter: {
      type: Object as PropType<StatFilter>,
      required: true
    }
  },
  setup (props) {
    const tags = computed(() => {
      const { filter } = props
      const byLabel = new Map<string, { type: string, tier: number, label: string }>()

      function addTag (label: string, type: string, tier: number) {
        byLabel.set(label + ':' + tier, { label, type, tier })
      }

      if (filter.mercenary?.tier) {
        let type: string
        switch (filter.mercenary.tier) {
          case 4: type = 'merc-gilded'; break
          case 3: type = 'tier-1'; break
          default: type = (filter.mercenary.maxTier) ? 'tier-2' : 'not-tier-1'; break
        }
        addTag(type === 'merc-gilded' ? 'filters.tier_gilded' : 'filters.tier', type, filter.mercenary.tier)
      }

      for (const source of filter.sources) {
        const { tier, rank } = source.modifier.info
        if (tier != null) addTag('filters.tier', tier === 1 ? 'tier-1' : tier === 2 ? 'tier-2' : 'not-tier-1', tier)
        if (rank != null) addTag('item.mod_rank', 'not-tier-1', rank)
      }
      return [...byLabel.values()].sort((a, b) => a.tier - b.tier)
    })

    const { t } = useI18n()
    return { t, tags }
  }
})
</script>

<style lang="postcss" module>
.tier-1, .tier-2, .not-tier-1, .merc-gilded {
  @apply rounded px-1;
  white-space: nowrap;
}

.tier-1 {
  @apply bg-orange-300 text-gray-900;
}
.tier-2 {
  @apply border -my-px border-orange-300 text-orange-200;
}
.not-tier-1 {
  @apply bg-gray-700 text-gray-300;
}
.merc-gilded {
  @apply bg-yellow-700 text-yellow-100;
}
</style>
