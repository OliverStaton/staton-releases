<template>
  <div class="p-6 flex flex-col items-center gap-2 text-center">
    <img class="w-14 h-14" src="/icon.png" alt="">
    <h2 class="text-lg font-semibold text-orange-200">Staton poe trade</h2>
    <p class="text-gray-500">{{ t('app.version', [Host.version]) }}</p>
    <p class="text-gray-300">Path of Exile 1 · Boosteroid</p>
  </div>
</template>

<script lang="ts">
import { defineComponent } from 'vue'
export default defineComponent({ name: 'settings.about', inheritAttrs: false })
</script>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { Host } from '@/web/background/IPC'

const { t } = useI18n()
</script>
