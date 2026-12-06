<template>
  <div class="mt-2 text-sm">
    <label>
      {{ t('item.ocr_attach_image') }}
      <input type="file" class="block w-full" accept="image/png,image/jpeg,image/webp"
        @click="emit('picker', true)" @cancel="emit('picker', false)" @change="load">
    </label>
    <p v-if="message" role="status">{{ t(message) }}</p>
    <template v-if="source">
      <p :id="hintId">{{ t('item.ocr_crop_hint') }}</p>
      <div class="relative inline-block max-w-full overflow-hidden border border-gray-600 align-top"
        @pointerdown="start" @pointermove="move" @pointerup="finish" @pointercancel="cancel">
        <img ref="image" :src="source" :aria-describedby="hintId" :alt="t('item.ocr_crop_preview')"
          draggable="false" class="block max-w-full max-h-52 select-none touch-none" @error="invalid">
        <div v-if="selection" aria-hidden="true" class="pointer-events-none absolute border-2 border-orange-400"
          :style="selectionStyle" />
      </div>
      <div class="flex gap-2 mt-1">
        <button v-if="selection" type="button" class="btn" @click="attach(false)">{{ t('item.ocr_include_crop') }}</button>
        <button v-else type="button" class="btn" @click="attach(true)">{{ t('item.ocr_use_cropped_file') }}</button>
        <button type="button" class="btn" @click="clear">{{ t('item.ocr_remove_image') }}</button>
      </div>
    </template>
  </div>
</template>

<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import type { OcrReportImage } from './ocr-diagnostic'

const emit = defineEmits<{
  (event: 'image', image?: OcrReportImage): void
  (event: 'picker', active: boolean): void
}>()
const { t } = useI18n()
const hintId = 'staton-ocr-crop-hint'
const source = ref('')
const image = ref<HTMLImageElement>()
const message = ref('')
const startPoint = ref<{ x: number; y: number; pointer: number }>()
const selection = ref<{ x: number; y: number; width: number; height: number }>()
const selectionStyle = computed(() => {
  const region = selection.value
  if (!region) return {}
  return {
    left: region.x * 100 + '%',
    top: region.y * 100 + '%',
    width: region.width * 100 + '%',
    height: region.height * 100 + '%'
  }
})

function clear () {
  if (source.value) URL.revokeObjectURL(source.value)
  source.value = ''
  message.value = ''
  selection.value = undefined
  startPoint.value = undefined
  emit('image')
}
onBeforeUnmount(() => { if (source.value) URL.revokeObjectURL(source.value) })

function invalid () {
  clear()
  message.value = 'item.ocr_image_invalid'
}

function load (event: Event) {
  emit('picker', false)
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (!file) return
  clear()
  if (!/^image\/(?:png|jpeg|webp)$/.test(file.type) || file.size > 15 * 1024 * 1024) {
    invalid()
    return
  }
  source.value = URL.createObjectURL(file)
}

function point (event: PointerEvent) {
  const bounds = image.value?.getBoundingClientRect()
  if (!bounds?.width || !bounds.height) return
  const clamp = (value: number) => Math.min(1, Math.max(0, value))
  return {
    x: clamp((event.clientX - bounds.left) / bounds.width),
    y: clamp((event.clientY - bounds.top) / bounds.height)
  }
}

function start (event: PointerEvent) {
  const origin = point(event)
  if (event.button !== 0 || !origin) return
  const pointerArea = event.currentTarget as HTMLElement
  pointerArea.setPointerCapture(event.pointerId)
  selection.value = undefined
  startPoint.value = { ...origin, pointer: event.pointerId }
  message.value = ''
  emit('image')
}

function move (event: PointerEvent) {
  const origin = startPoint.value
  const end = point(event)
  if (!origin || origin.pointer !== event.pointerId || !end) return
  selection.value = {
    x: Math.min(origin.x, end.x),
    y: Math.min(origin.y, end.y),
    width: Math.abs(end.x - origin.x),
    height: Math.abs(end.y - origin.y)
  }
}

function finish (event: PointerEvent) {
  move(event)
  startPoint.value = undefined
  if ((selection.value?.width ?? 0) < 0.02 || (selection.value?.height ?? 0) < 0.02) selection.value = undefined
}

function cancel () {
  startPoint.value = undefined
  selection.value = undefined
}

function attach (alreadyCropped: boolean) {
  const target = image.value
  const region = alreadyCropped ? { x: 0, y: 0, width: 1, height: 1 } : selection.value
  if (!target || !region) return
  const { naturalWidth, naturalHeight } = target
  const width = Math.floor(region.width * naturalWidth)
  const height = Math.floor(region.height * naturalHeight)
  if (width < 24 || height < 24 || naturalWidth * naturalHeight > 40_000_000) {
    message.value = 'item.ocr_image_invalid'
    return
  }
  const scale = Math.min(1, 1600 / Math.max(width, height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  if (canvas.width < 24 || canvas.height < 24) {
    message.value = 'item.ocr_image_invalid'
    return
  }
  const context = canvas.getContext('2d', { alpha: false })
  if (!context) return
  context.drawImage(target, Math.floor(region.x * naturalWidth), Math.floor(region.y * naturalHeight), width, height,
    0, 0, canvas.width, canvas.height)
  const jpeg = canvas.toDataURL('image/jpeg', 0.78).slice('data:image/jpeg;base64,'.length)
  if (!jpeg || jpeg.length > 900_000) {
    message.value = 'item.ocr_image_invalid'
    return
  }
  emit('image', { jpeg, width: canvas.width, height: canvas.height })
  message.value = 'item.ocr_image_ready'
}
</script>
