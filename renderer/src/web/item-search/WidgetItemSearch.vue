<template>
  <Widget :config="config" :move-handles="['tl', 'bl']" :removable="false" :inline-edit="false">
    <div class="widget-default-style flex flex-col p-1 gap-1" style="min-width: 24rem;">
      <transition-group v-if="selected.length"
        tag="div" :class="$style.selectedItems"
        :enter-active-class="$style.selectedItemEnter">
        <button v-for="item in selected" :key="item.info.refName + item.discr"
          :class="$style.selectedItem"
          @click="selectedItemClick($event, item)">
          <ItemQuickPrice
            :item-img="item.info.icon"
            :price="item.price"
            currency-text />
          <div :class="$style.name">{{ item.info.name }}</div>
          <div v-if="item.discr" :class="$style.name">{{ t(item.discr) }}</div>
        </button>
      </transition-group>
      <UiTimeout v-if="!showSearch"
        ref="showTimeout"
        @timeout="makeInvisible"
        class="self-center" :ms="4000" />
      <div v-else :class="$style.searchWrapper">
        <div class="flex gap-x-1 p-1">
          <input type="text" :placeholder="t(':input')" class="rounded bg-gray-900 px-1 flex-1"
            v-model="searchValue">
          <button @click="clearSelectedItems" class="btn"><i class="fas fa-times" /> {{ t(':reset') }}</button>
        </div>
        <div class="flex gap-x-2 px-2 mb-px1 py-1">
          <span>{{ t(':heist_target') }}</span>
          <div class="flex gap-x-1">
            <button :class="{ 'border': (typeFilter === 'gem') }" class="rounded px-2 bg-gray-900"
              @click="typeFilter = 'gem'">{{ t(':target_gem') }}</button>
            <button :class="{ 'border': (typeFilter === 'replica') }" class="rounded px-2 bg-gray-900"
              @click="typeFilter = 'replica'">{{ t(':target_replica') }}, <span class="line-through text-gray-600">Base items</span></button>
          </div>
        </div>
        <div class="flex flex-col">
          <div v-for="item in (results || [])" :key="item.name"
            :class="$style.searchItem">
            <img :src="item.icon" :class="$style.icon">
            <div class="flex flex-col">
              <div :class="$style.name">{{ item.name }}</div>
              <div :class="$style.selectButtons">
                <button @click="selectItem(item, {})">{{ t('Select') }}</button>
              </div>
            </div>
          </div>
          <div v-if="results === false"
            :class="$style.searchMessage"><i class="fas fa-search" /> {{ t(':too_many') }}</div>
          <div v-else-if="!results.length"
            :class="$style.searchMessage"><i class="fas fa-exclamation-triangle" /> {{ t(':not_found') }}</div>
        </div>
      </div>
    </div>
  </Widget>
</template>

<script lang="ts">
import { ref } from 'vue'
import { distance } from 'fastest-levenshtein'
import { BaseType, ITEM_BY_TRANSLATED, ITEMS_ITERATOR, CLIENT_STRINGS as _$, ALTQ_GEM_NAMES, REPLICA_UNIQUE_NAMES } from '@/assets/data'
import { AppConfig } from '@/web/Config'
import { CurrencyValue } from '@/web/background/Prices'
import type { WidgetSpec } from '../overlay/interfaces'
import { ItemSearchWidget } from './widget.js'

export default {
  widget: {
    type: 'item-search',
    instances: 'single',
    initInstance: (): ItemSearchWidget => {
      return {
        wmId: 0,
        wmType: 'item-search',
        wmTitle: '{icon=fa-search}',
        wmWants: 'hide',
        wmZorder: null,
        wmFlags: ['invisible-on-blur'],
        anchor: {
          pos: 'tl',
          x: 10,
          y: 20
        },
        ocrGemsKey: null
      }
    }
  } satisfies WidgetSpec
}

interface SelectedItem {
  info: BaseType
  discr?: string
  chaos?: number
  price?: CurrencyValue
}

function useSelectedItems () {
  const items = ref<SelectedItem[]>([])

  function addItem (newItem: SelectedItem) {
    if (items.value.some(item =>
      item.info.name === newItem.info.name &&
      item.discr === newItem.discr
    )) return false

    if (items.value.length < 5) {
      items.value.push(newItem)
      items.value.sort((a, b) => {
        return (b.chaos ?? 0) - (a.chaos ?? 0)
      })
    } else {
      items.value = [newItem]
    }
    return true
  }

  function clearItems () {
    items.value = []
  }

  return { items, addItem, clearItems }
}

function findItems (opts: {
  search: string
  namespace: 'GEM' | 'UNIQUE'
  itemNames: () => Generator<string>
}): BaseType[] | false {
  const search = opts.search.trim()
  const lcSearch = search.toLowerCase().split(/\s+/).sort((a, b) => b.length - a.length)
  const lcLongestWord = lcSearch[0]
  if (search.length < 3) return false

  const MAX_RESULTS = 5 // NOTE: don't want to pick from too many results
  const out = []
  for (const itemName of opts.itemNames()) {
    const lcName = itemName.toLowerCase()
    if (
      lcSearch.every(part => lcName.includes(part)) &&
      ((AppConfig().language === 'cmn-Hant') || lcName.split(/\s+/).some(part => part.startsWith(lcLongestWord)))
    ) {
      const match = ITEM_BY_TRANSLATED(opts.namespace, itemName)
      out.push(...match ?? [])
      if (out.length > MAX_RESULTS) return false
    }
  }
  return out
}

function fuzzyFindHeistGem (badStr: string) {
  badStr = badStr.toLowerCase()

  const qualities = [
    ['Anomalous', _$.QUALITY_ANOMALOUS.toString().slice(2, -2)],
    ['Divergent', _$.QUALITY_DIVERGENT.toString().slice(2, -2)],
    ['Phantasmal', _$.QUALITY_PHANTASMAL.toString().slice(2, -2)]
  ]

  let bestMatch: { name: string, altQuality: string } | undefined
  let minDist = Infinity
  for (const name of ALTQ_GEM_NAMES()) {
    for (const [altQuality, reStr] of qualities) {
      const exactStr = reStr.replace('(.*)', name).toLowerCase()
      if (Math.abs(exactStr.length - badStr.length) > 5) {
        continue
      }

      const dist = distance(badStr, exactStr)
      if (dist < minDist) {
        bestMatch = { name, altQuality }
        if (dist === 0) return bestMatch
        minDist = dist
      }
    }
  }
  return bestMatch
}

function * transfiguredGems () {
  yield * ITEMS_ITERATOR('"namespace":"GEM"', ['"transfigured":true'])
}

function rewardNameKey (name: string) {
  return name.toLowerCase().replace(/[’']/g, "'").replace(/\s+/g, '')
}
</script>

<script setup lang="ts">
import { shallowRef, computed, nextTick, inject } from 'vue'
import { useI18nNs } from '@/web/i18n'
import { WidgetManager } from '../overlay/interfaces'
import { usePoeninja } from '@/web/background/Prices'
import { Host } from '@/web/background/IPC'
import { createVirtualItem, ItemRarity } from '@/parser/ParsedItem'
import { ItemCategory } from '@/parser'

import ItemQuickPrice from '@/web/ui/ItemQuickPrice.vue'
import Widget from '../overlay/Widget.vue'
import UiTimeout from '@/web/ui/UiTimeout.vue'

const props = defineProps<{
  config: ItemSearchWidget
}>()

const wm = inject<WidgetManager>('wm')!
const { t } = useI18nNs('item_search')
const { findPriceByQuery, autoCurrency, queuePricesFetch } = usePoeninja()

const showTimeout = shallowRef<{ reset: () => void } | null>(null)

nextTick(() => {
  props.config.wmFlags = ['invisible-on-blur']
})

const searchValue = shallowRef('')
const { items: selected, addItem, clearItems } = useSelectedItems()

const typeFilter = shallowRef<'gem' | 'replica'>('gem')

Host.onEvent('MAIN->CLIENT::ocr-text', (e) => {
  if (e.target !== 'heist-gems') return

  if (e.fromScreen) {
    const readNames = new Set(e.paragraphs.map(rewardNameKey))
    const replicas = ITEMS_ITERATOR('"namespace":"UNIQUE"', ['"refName":"Replica'])
    const matches = [...replicas, ...transfiguredGems()]
      .filter(item => readNames.has(rewardNameKey(item.name)) || readNames.has(rewardNameKey(item.refName)))
      .slice(0, 5)
    if (matches.length === 0) {
      Host.selfDispatch({ name: 'MAIN->CLIENT::shortcut-feedback', payload: { kind: 'no-rewards' } })
      return
    }
    clearItems()
    for (const item of matches) selectItem(item, { withTimeout: true })
    return
  }

  for (const para of e.paragraphs) {
    const res = fuzzyFindHeistGem(para)
    if (!res) continue
    const item = ITEM_BY_TRANSLATED('GEM', res.name)?.[0]
    if (item) selectItem(item, { altQuality: res.altQuality, withTimeout: true })
  }
})

function selectItem (item: BaseType, opts: { altQuality?: string, withTimeout?: true }) {
  queuePricesFetch()

  const price = findPriceByQuery({
    ns: item.namespace,
    name: opts.altQuality ? `${opts.altQuality} ${item.refName}` : item.refName,
    variant: item.unique?.base ?? '1'
  })
  const isAdded = addItem({
    info: item,
    discr: opts.altQuality,
    chaos: price?.chaos,
    price: (price != null) ? autoCurrency(price.chaos) : undefined
  })
  if (isAdded && opts.withTimeout) {
    wm.show(props.config.wmId)
    props.config.wmFlags = []
    nextTick(() => showTimeout.value?.reset())
  }
  searchValue.value = ''
}

const results = computed(() => {
  if (typeFilter.value === 'gem') {
    return findItems({
      search: searchValue.value,
      namespace: 'GEM',
      itemNames: function * () { for (const item of transfiguredGems()) yield item.name }
    })
  } else {
    return findItems({
      search: searchValue.value,
      namespace: 'UNIQUE',
      itemNames: REPLICA_UNIQUE_NAMES
    })
  }
})

function clearSelectedItems () {
  clearItems()
  props.config.wmFlags = ['invisible-on-blur']
}

const showSearch = wm.active

function makeInvisible () {
  props.config.wmFlags = ['invisible-on-blur']
}

function selectedItemClick (e: MouseEvent, item: SelectedItem) {
  const parsed = (item.info.namespace === 'GEM')
    ? createVirtualItem({
        category: ItemCategory.Gem,
        info: item.info,
        gemLevel: 1
      })
    : createVirtualItem({
        rarity: ItemRarity.Unique,
        info: item.info
      })

  Host.selfDispatch({
    name: 'MAIN->CLIENT::item-text',
    payload: {
      clipboard: parsed.rawText,
      item: parsed,
      position: { x: e.clientX, y: e.clientY },
      focusOverlay: true,
      target: 'price-check'
    }
  })
}
</script>

<style lang="postcss" module>
.searchItem {
  display: flex;
  padding-left: theme('spacing.1');
  padding-top: theme('spacing.1');

  &:hover {
    background: linear-gradient(to left, theme('colors.gray.800'), theme('colors.gray.900'));
  }

  & .icon {
    align-self: start;
    object-position: center;
    object-fit: contain;
    width: 3rem;
    height: 3rem;
  }

  & .name {
    display: flex;
    align-items: center;
    height: theme('spacing.8');
    padding: 0 theme('spacing.1');
  }

  & .selectButtons {
    display: flex;
    gap: theme('spacing.1');

    & > button {
      @apply text-gray-600;
      @apply px-1;
      @apply rounded;
    }
  }

  &:hover .selectButtons > button {
    @apply text-gray-400;
    @apply bg-gray-700;
  }
}

.searchMessage {
  text-align: center;
  padding: theme('spacing.8');
  max-width: 20rem;
}

.selectedItems, .searchWrapper {
  background: theme('colors.gray.800');
  border-radius: theme('borderRadius.DEFAULT');
}

.selectedItems {
  display: flex;
  gap: theme('spacing.1');
}

.selectedItem {
  display: flex;
  flex-direction: column;
  @apply rounded px-1 pb-1 pt-0.5;

  &:hover {
    @apply bg-gray-700;
  }

  & > .name {
    padding-left: theme('spacing.1');
    max-width: 7rem;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
}

@keyframes selectedItemEnter {
  0% { @apply bg-transparent; }
  50% { @apply bg-gray-700; }
  100% { @apply bg-transparent; }
}
.selectedItemEnter {
  animation: selectedItemEnter 0.8s linear;
}
</style>
