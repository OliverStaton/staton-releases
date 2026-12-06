<template>
  <input
    @keydown.prevent.stop="captureKey"
    :placeholder="modelValue || t('settings.no_key')"
    :class="{ 'placeholder-red-400': !modelValue }"
    class="rounded bg-gray-900 px-1 text-center font-poe" />
</template>

<script lang="ts">
import { defineComponent, PropType } from 'vue'
import { useI18n } from 'vue-i18n'
import { KeyToCode, isModKey, keyboardShortcut } from '@ipc/KeyToCode'

export default defineComponent({
  emits: ['update:modelValue'],
  props: {
    modelValue: {
      type: String as PropType<string | null>,
      default: null
    },
    noModKeys: {
      type: Boolean,
      default: false
    },
    required: {
      type: Boolean,
      default: false
    }
  },
  setup (props, ctx) {
    const { t } = useI18n()

    return {
      t,
      captureKey (e: KeyboardEvent) {
        if (e.repeat || e.metaKey) return
        if (e.code === 'Backspace') {
          if (!props.required) {
            ctx.emit('update:modelValue', null)
          }
          return
        }

        const key = keyboardShortcut(e.code, false, false, false, e.key)
        if (!Object.hasOwn(KeyToCode, key) || isModKey(key) || key === 'F12') return
        const shortcut = keyboardShortcut(e.code, e.ctrlKey, e.shiftKey, e.altKey, e.key)
        if (props.noModKeys && shortcut !== key) return
        ctx.emit('update:modelValue', shortcut)
      }
    }
  }
})
</script>
