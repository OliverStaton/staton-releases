<template>
  <transition
    enter-active-class="animate__animated animate__fadeIn"
    leave-active-class="animate__animated animate__backOutDown">
    <div v-if="show" class="staton-startup-notice pointer-events-none" :class="$style.widget">
      <div :class="$style.box">
        <div class="flex items-center gap-3 py-2 px-4">
          <img class="w-8 h-8" src="/icon.png" alt="">
          <div>
            <div class="text-base font-semibold text-orange-200">Staton poe trade</div>
            <p>{{ t('app_is_ready') }}</p>
            <p v-if="updateVersion" class="staton-startup-update mt-1 text-orange-200" role="status">
              {{ t('updates.available', [updateVersion]) }}
            </p>
          </div>
        </div>
      </div>
    </div>
  </transition>
</template>

<script setup lang="ts">
import { computed, onUnmounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Host } from '@/web/background/IPC'
import { AppConfig } from '@/web/Config'

const { t } = useI18n()

const show = shallowRef(false)
const updateState = computed(() => Host.updateInfo.value.state)
const updateVersion = computed(() => {
  const info = Host.updateInfo.value
  return info.state === 'update-available' ? info.version : undefined
})

let shownAt = 0
let hideTimer: ReturnType<typeof setTimeout> | undefined

function scheduleHide () {
  clearTimeout(hideTimer)
  const state = updateState.value
  const remaining = state === 'update-available' ? 4500
    : (state === 'checking-for-update' ? 8500 : 2500) - (performance.now() - shownAt)
  hideTimer = setTimeout(() => { show.value = false }, Math.max(0, remaining))
}

const attached = Host.onEvent('MAIN->OVERLAY::overlay-attached', () => {
  if (!show.value && AppConfig().showAttachNotification) {
    shownAt = performance.now()
    show.value = true
    scheduleHide()
  }
})
watch(updateState, () => {
  if (show.value) scheduleHide()
})
onUnmounted(() => {
  clearTimeout(hideTimer)
  attached.abort()
})
</script>

<style lang="postcss" module>
.widget {
  position: absolute;
  display: flex;
  width: 100%;
  justify-content: center;
  bottom: 20%;
}

.box {
  position: relative;
  display: flex;
  @apply bg-gray-800;
  @apply text-gray-100;
  @apply rounded-lg;
  border: 1px solid #5b4438;
}
</style>
