<template>
  <aside v-if="active && update && dismissed !== update.version" class="staton-update-notice">
    <div class="flex items-center gap-2">
      <i class="fas fa-arrow-circle-up staton-update-icon" aria-hidden="true" />
      <p class="flex-1 font-medium" role="status">{{ t('updates.available', [update.version]) }}</p>
      <button type="button" class="staton-update-close" :aria-label="t('updates.dismiss')"
        @click="dismissed = update.version">
        <i class="fas fa-times" aria-hidden="true" />
      </button>
    </div>
    <p v-if="update.installStatus === 'error'" class="staton-update-error" role="status">
      {{ t('updates.install_failed') }}
    </p>
    <div class="flex flex-wrap items-center gap-2">
      <button v-if="update.canInstall && Host.isElectron" type="button" class="btn staton-update-install"
        :disabled="update.installStatus === 'downloading'" @click="installUpdate">
        {{ t(update.installStatus === 'downloading' ? 'updates.downloading' : 'updates.install_now') }}
      </button>
      <a class="staton-update-link" :href="update.releaseUrl" target="_blank" rel="noopener">
        {{ t('updates.downloads_page') }}
      </a>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, shallowRef } from 'vue'
import { useI18n } from 'vue-i18n'
import { Host } from '@/web/background/IPC'

defineProps<{ active: boolean }>()
const { t } = useI18n()
const dismissed = shallowRef<string>()
const update = computed(() => Host.updateInfo.value.state === 'update-available'
  ? Host.updateInfo.value
  : undefined)

function installUpdate () {
  Host.sendEvent({ name: 'CLIENT->MAIN::user-action', payload: { action: 'install-update' } })
}
</script>

<style scoped>
.staton-update-notice {
  position: absolute;
  top: 0.75rem;
  left: 50%;
  transform: translateX(-50%);
  z-index: 60;
  display: grid;
  gap: 0.5rem;
  width: max-content;
  max-width: min(24rem, calc(100% - 1.5rem));
  padding: 0.625rem 0.75rem;
  border: 1px solid #755343;
  border-radius: 0.5rem;
  background: #28201b;
  color: #f1e4da;
  box-shadow: 0 3px 12px #100a0780;
}

.staton-update-icon,
.staton-update-error {
  color: #dfae92;
}

.staton-update-close {
  padding: 0.25rem 0.375rem;
  border-radius: 0.25rem;
  color: #d4b9a8;
}

.staton-update-close:hover {
  background: #443028;
}

.staton-update-install {
  min-height: 1.75rem;
  background: #bd8568;
  color: #1a1310;
  font-weight: 650;
}

.staton-update-install:disabled {
  opacity: 0.75;
}

.staton-update-link {
  color: #dec2b1;
  text-decoration: underline;
}
</style>
