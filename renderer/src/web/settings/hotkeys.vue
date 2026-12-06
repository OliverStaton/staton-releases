<template>
  <div class="max-w-md p-2">
    <div class="mb-2 bg-gray-700 rounded px-2 py-1 leading-none">
      <i class="fas fa-info-circle"></i> {{ t('settings.clear_hotkey') }}
    </div>
    <div class="flex flex-col gap-4 mb-8">
      <HotkeysGeneric :hotkeys="hotkeys" />
    </div>
    <div v-if="Host.isCloud" class="flex gap-3 mb-4">
      <span class="flex-1">{{ t('settings.boosteroid_bind') }}</span>
      <kbd class="text-gray-300">{{ BOOSTEROID_BIND_KEY }}</kbd>
    </div>
    <div v-if="Host.isCloud" class="flex gap-3 text-gray-500">
      <span class="flex-1">{{ t('settings.stash_scroll') }}</span>
      <span>{{ t('settings.local_game_only') }}</span>
    </div>
    <div v-else class="mb-8 flex">
      <label class="flex-1">{{ t('settings.stash_scroll') }}</label>
      <div class="flex gap-x-4">
        <ui-radio v-model="stashScroll" :value="true" class="font-poe">Ctrl + MouseWheel</ui-radio>
        <ui-radio v-model="stashScroll" :value="false">{{ t('Disabled') }}</ui-radio>
      </div>
    </div>
  </div>
</template>

<script lang="ts">
export default {
  name: 'settings.hotkeys'
}
</script>

<script setup lang="ts">
import { computed } from 'vue'
import { BOOSTEROID_BIND_KEY } from '@ipc/KeyToCode'
import { Host } from '@/web/background/IPC'
import { useI18n } from 'vue-i18n'
import { configProp, configModelValue, _configModelValue, findWidget } from './utils'
import { PriceCheckWidget, DelveGridWidget } from '@/web/overlay/interfaces'
import { ItemCheckWidget } from '../item-check/widget.js'

import UiRadio from '@/web/ui/UiRadio.vue'
import HotkeysGeneric, { HotkeySchema } from '../settings/HotkeysGeneric.vue'

const props = defineProps(configProp())

const hotkeys = computed<HotkeySchema[]>(() => {
  const priceCheckWidget = findWidget<PriceCheckWidget>('price-check', props.config)!
  const itemCheckWidget = findWidget<ItemCheckWidget>('item-check', props.config)!
  const delveGridWidget = findWidget<DelveGridWidget>('delve-grid', props.config)!
  return [{
    translationKey: 'price_check.name',
    items: [{
      translationKey: 'price_check.hotkey',
      config: {
        modKey: _configModelValue(priceCheckWidget, 'hotkeyHold'),
        nonModKey: _configModelValue(priceCheckWidget, 'hotkey')
      }
    }, {
      translationKey: 'price_check.hotkey_locked',
      config: _configModelValue(priceCheckWidget, 'hotkeyLocked')
    }]
  }, {
    translationKey: 'settings.overlay',
    config: _configModelValue(props.config, 'overlayKey'),
    required: true
  }, {
    translationKey: 'settings.item_and_map_check',
    config: _configModelValue(itemCheckWidget, 'hotkey')
  }, {
    translationKey: 'settings.delve_grid',
    config: _configModelValue(delveGridWidget, 'toggleKey')
  }]
})

const stashScroll = configModelValue(() => props.config, 'stashScroll')

const { t } = useI18n()
</script>
