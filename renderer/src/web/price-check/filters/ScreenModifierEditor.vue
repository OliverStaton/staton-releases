<template>
  <div class="my-2 p-2 rounded bg-gray-900 space-y-2" @keydown.enter.prevent.stop="apply">
    <input v-if="!fixedTemplate" v-model="query" type="search" class="bg-gray-800 rounded px-2 py-1 w-full"
      :placeholder="t('filters.find_catalogue_mod')" :aria-label="t('filters.find_catalogue_mod')" />
    <template v-if="!fixedTemplate">
      <div v-if="choices.length" class="max-h-32 overflow-y-auto">
        <button v-for="choice in choices" :key="choice" type="button"
          :aria-pressed="template === choice"
          class="block text-left w-full px-2 py-1 rounded hover:bg-gray-700"
          :class="{ 'bg-gray-700': template === choice }" @click="template = choice">{{ choice }}</button>
      </div>
      <p v-else class="text-sm text-gray-500">{{ t('filters.catalogue_search_hint') }}</p>
    </template>
    <div class="flex flex-wrap items-center gap-2">
      <input v-if="template.includes('#')" v-model="value" type="text" inputmode="decimal"
        class="bg-gray-800 rounded px-2 py-1 w-28" :placeholder="t('filters.manual_roll')"
        :aria-label="t('filters.manual_roll')" />
      <button type="button" class="btn" :disabled="!template || (template.includes('#') && !value.trim())"
        @click="apply">{{ t('filters.apply_correction') }}</button>
      <button type="button" class="px-2 py-1 text-gray-400" @click="emit('cancel')">{{ t('Cancel') }}</button>
    </div>
    <p v-if="invalid" class="text-sm text-orange-300" role="status">{{ t('filters.invalid_correction') }}</p>
  </div>
</template>

<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import type { ParsedItem } from '@/parser'
import type { ModifierType } from '@/parser/modifiers'
import type { ModifierInfo } from '@/parser/advanced-mod-desc'
import { screenModChoices } from '@/parser/ScreenModifierRecovery'
import type { StatFilter } from './interfaces'
import { makeScreenCorrection } from './screen-correction'

const props = defineProps<{
  item: ParsedItem
  original: string
  type: ModifierType
  fixedTemplate?: string
  initialValue?: number
  info?: ModifierInfo
}>()
const emit = defineEmits<{
  (event: 'apply', filter: StatFilter): void
  (event: 'cancel'): void
}>()
const { t } = useI18n()
const query = ref(props.fixedTemplate ? '' : props.original.replace(/^\s*[+-]?\d+(?:\.\d+)?\s*%?\s*/, ''))
const template = ref(props.fixedTemplate ?? '')
const value = ref(props.initialValue == null ? '' : String(props.initialValue))
const invalid = ref(false)
const choices = computed(() => screenModChoices(query.value, props.type, props.item.category))

watch(query, () => {
  template.value = ''
  invalid.value = false
})

function apply () {
  const filter = makeScreenCorrection(props.item, {
    type: props.type, original: props.original, template: template.value, value: value.value, info: props.info
  })
  invalid.value = !filter
  if (filter) emit('apply', filter)
}
</script>
