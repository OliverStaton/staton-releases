<template>
  <div
    style="top: 0; left: 0; height: 100%; width: 100%; position: absolute;"
    class="flex grow h-full pointer-events-none" :class="{
    'flex-row': clickPosition === 'stash',
    'flex-row-reverse': clickPosition === 'inventory'
  }">
    <div v-if="!isBrowserShown" class="layout-column shrink-0"
      :style="{ width: placement.inset + 'px' }">
    </div>
    <div id="price-window" class="staton-panel layout-column shrink-0 text-gray-200 pointer-events-auto"
      :style="{ width: (isBrowserShown ? browserPanelWidth : placement.width) + 'px' }">
      <header class="staton-header">
        <div class="staton-identity">
          <img src="/icon.png" alt="">
          <strong>Staton poe trade</strong>
        </div>
        <button class="staton-league truncate" @click="openLeagueSelection">{{ title }}</button>
        <ui-popover v-if="stableOrbCost" trigger="click" boundary="#price-window">
          <template #target>
            <button><i class="fas fa-exchange-alt" /> {{ stableOrbCost }}</button>
          </template>
          <template #content>
            <item-quick-price class="text-base"
              :price="{ min: stableOrbCost, max: stableOrbCost, currency: 'chaos' }"
              item-img="/images/divine.png"
            />
            <div v-for="i in 9" :key="i">
              <div class="pl-1">{{ i / 10 }} div ⇒ {{ Math.round(stableOrbCost * i / 10) }} c</div>
            </div>
          </template>
        </ui-popover>
        <i v-else-if="xchgRateLoading()" class="fas fa-dna fa-spin px-2" />
        <button v-if="screenReading !== undefined" class="staton-close"
          :title="t('item.copy_ocr_diagnostic')" :aria-label="t('item.copy_ocr_diagnostic')" @click="copyDiagnostic">
          <i class="far fa-clipboard" aria-hidden="true" />
        </button>
        <button class="staton-close" @click="closePriceCheck" title="Close" aria-label="Close">
          <i class="fas fa-times" aria-hidden="true" />
        </button>
      </header>
      <div class="grow layout-column min-h-0 bg-gray-800">
        <background-info />
        <p v-if="diagnosticStatus" class="px-4 py-1 text-sm text-orange-200" role="status">{{ t(diagnosticStatus) }}</p>
        <p v-if="visibleReportDelivery" class="px-4 py-1 text-sm text-orange-200" role="status">
          {{ t('item.ocr_send_status.' + visibleReportDelivery) }}
        </p>
        <check-position-circle v-if="showCheckPos"
          :position="checkPosition" style="z-index: -1;" />
        <div v-if="item?.isErr()" class="overflow-y-auto">
          <ui-error-box class="m-4">
            <template #name>{{ t(item.error.name) }}</template>
            <p>{{ t(item.error.message) }}</p>
            <input v-if="screenReading == null" v-model="reportItemName" maxlength="160"
              class="w-full mt-1 rounded bg-gray-900 px-2 py-1 text-sm text-gray-200"
              :aria-label="t('item.error_report_item_name')" :placeholder="t('item.error_report_item_name')">
            <details v-if="canSendReport" class="mt-2 text-sm">
              <summary>{{ t('item.ocr_local_export') }}</summary>
              <ocr-report-image :key="reportRevision" @image="updateReportImage" @picker="setReportPicker" />
              <button class="btn mt-1" @click="saveErrorReport">{{ t('item.save_error_report') }}</button>
            </details>
            <ocr-report-image v-else-if="screenReading !== undefined" :key="reportRevision"
              @image="updateReportImage" @picker="setReportPicker" />
            <template #actions>
              <button v-if="canSendReport" class="btn staton-search" :disabled="reportSendDisabled" @click="sendErrorReport">
                {{ t('item.ocr_send_report') }}
              </button>
              <button v-else class="btn staton-search" @click="saveErrorReport">{{ t('item.save_error_report') }}</button>
            </template>
          </ui-error-box>
          <pre v-if="item.error.rawText" class="bg-gray-900 rounded m-4 overflow-x-hidden p-2">{{ item.error.rawText }}</pre>
        </div>
        <template v-else-if="item?.isOk()">
          <details v-if="screenReading" class="px-4 py-1 text-sm">
            <summary>{{ t('item.ocr_review_modifiers') }}</summary>
            <input v-model="reportModifierName" maxlength="160"
              class="w-full mt-1 rounded bg-gray-900 px-2 py-1 text-sm text-gray-200"
              :aria-label="t('item.ocr_report_modifier_name')" :placeholder="t('item.ocr_report_modifier_name')">
            <button v-if="canSendReport" class="btn staton-search mt-1" :disabled="reportSendDisabled" @click="sendErrorReport">
              {{ t('item.ocr_send_report') }}
            </button>
            <details class="mt-2">
              <summary>{{ t('item.ocr_local_export') }}</summary>
              <ocr-report-image :key="reportRevision" @image="updateReportImage" @picker="setReportPicker" />
              <button class="btn mt-1" @click="saveErrorReport">{{ t('item.save_error_report') }}</button>
            </details>
          </details>
          <unidentified-resolver :item="item.value" @identify="handleIdentification($event)" />
          <checked-item v-if="isLeagueSelected"
            :item="item.value" :advanced-check="advancedCheck" />
        </template>
        <div v-if="isBrowserShown" class="bg-gray-900 px-6 py-2 truncate">
          <i18n-t keypath="app.toggle_browser_hint" tag="div">
            <span class="bg-gray-400 text-gray-900 rounded px-1">{{ overlayKey }}</span>
          </i18n-t>
        </div>
      </div>
    </div>
    <webview v-if="isBrowserShown" ref="iframeEl"
      class="pointer-events-auto flex-1"
      width="100%" height="100%" />
    <div v-else-if="showSidecar" class="layout-column flex-1 min-w-0">
      <div class="flex" :class="{
        'flex-row': clickPosition === 'stash',
        'flex-row-reverse': clickPosition === 'inventory'
      }">
        <related-items v-if="item?.isOk()" class="pointer-events-auto"
          :item="item.value" :click-position="clickPosition" />
        <rate-limiter-state class="pointer-events-auto" />
      </div>
    </div>
  </div>
</template>

<script lang="ts">
import { defineComponent, inject, PropType, shallowRef, watch, computed, nextTick, provide, onBeforeUnmount } from 'vue'
import { Result, ok, err } from 'neverthrow'
import { useI18n } from 'vue-i18n'
import UiErrorBox from '@/web/ui/UiErrorBox.vue'
import UiPopover from '@/web/ui/Popover.vue'
import CheckedItem from './CheckedItem.vue'
import BackgroundInfo from './BackgroundInfo.vue'
import { MainProcess, Host } from '@/web/background/IPC'
import { usePoeninja } from '../background/Prices'
import { useLeagues } from '@/web/background/Leagues'
import { AppConfig } from '@/web/Config'
import { ItemCategory, ItemRarity, parseClipboard, ParsedItem } from '@/parser'
import { isStashQualityList, parseScreenRead } from '@/parser/ScreenRead'
import type { OcrCaptureFailure, OcrFailureReport, OcrReportDelivery, ScreenItem } from '@ipc/types'
import { diagnoseOcr, type OcrReportImage } from './ocr-diagnostic'
import OcrReportImagePicker from './OcrReportImage.vue'
import { pricePanelPlacement } from './price-panel-placement'
import RelatedItems from './related-items/RelatedItems.vue'
import RateLimiterState from './trade/RateLimiterState.vue'
import UnidentifiedResolver from './unidentified-resolver/UnidentifiedResolver.vue'
import CheckPositionCircle from './CheckPositionCircle.vue'
import ItemQuickPrice from '@/web/ui/ItemQuickPrice.vue'
import { PriceCheckWidget, WidgetManager, WidgetSpec } from '../overlay/interfaces'

type ParseError = { name: string; message: string; rawText: ParsedItem['rawText'] }

export default defineComponent({
  widget: {
    type: 'price-check',
    instances: 'single',
    initInstance: (): PriceCheckWidget => {
      return {
        wmId: 0,
        wmType: 'price-check',
        wmTitle: '',
        wmWants: 'hide',
        wmZorder: 'exclusive',
        wmFlags: ['hide-on-blur', 'menu::skip'],
        showRateLimitState: false,
        apiLatencySeconds: 2,
        collapseListings: 'api',
        smartInitialSearch: true,
        lockedInitialSearch: true,
        activateStockFilter: false,
        builtinBrowser: false,
        hotkey: 'D',
        hotkeyHold: 'Ctrl',
        hotkeyLocked: 'Ctrl + Alt + D',
        showSeller: false,
        searchStatRange: 10,
        showCursor: true,
        requestPricePrediction: false,
        merchantOnly: true,
        defaultCurrency: null
      }
    }
  } satisfies WidgetSpec,
  components: {
    CheckedItem,
    UnidentifiedResolver,
    BackgroundInfo,
    RelatedItems,
    RateLimiterState,
    CheckPositionCircle,
    ItemQuickPrice,
    UiErrorBox,
    UiPopover,
    OcrReportImage: OcrReportImagePicker
  },
  props: {
    config: {
      type: Object as PropType<PriceCheckWidget>,
      required: true
    }
  },
  setup (props) {
    const wm = inject<WidgetManager>('wm')!
    const { xchgRate, initialLoading: xchgRateLoading, queuePricesFetch } = usePoeninja()

    nextTick(() => {
      props.config.wmWants = 'hide'
      props.config.wmFlags = ['hide-on-blur', 'menu::skip']
    })

    const item = shallowRef<null | Result<ParsedItem, ParseError>>(null)
    const advancedCheck = shallowRef(false)
    const checkPosition = shallowRef({ x: 1, y: 1 })
    const screenReading = shallowRef<ScreenItem | null>()
    const retryReading = shallowRef<ScreenItem>()
    const diagnosticStatus = shallowRef('')
    const reportItemName = shallowRef('')
    const reportModifierName = shallowRef('')
    const captureFailure = shallowRef<OcrCaptureFailure>()
    const scanDiagnostics = shallowRef<Pick<OcrFailureReport, 'scan' | 'retryScan' | 'captureId' | 'selectedRetry'>>({})
    const serializedOcr = shallowRef('')
    const reportImage = shallowRef<OcrReportImage>()
    const reportPicker = shallowRef(false)
    const reportRevision = shallowRef(0)
    const reportDelivery = shallowRef<OcrReportDelivery | 'sending'>()
    const automaticDelivery = shallowRef<OcrReportDelivery>()
    const missingOcrModifier = shallowRef<string>()
    const visibleReportDelivery = computed(() => reportDelivery.value ?? automaticDelivery.value)
    const canSendReport = computed(() => Host.ocrReportsAvailable && Host.isElectron && screenReading.value !== undefined)
    const reportSendDisabled = computed(() =>
      reportDelivery.value === 'sending' || reportDelivery.value === 'sent' || reportDelivery.value === 'already-sent')
    let requestId: string | undefined
    let automaticRequestId: string | undefined
    let reportTimer: number | undefined
    const diagnosticStage = computed(() => {
      const result = item.value
      if (!result || screenReading.value === undefined) return
      const needsReview = result.isOk() && (result.value.unknownModifiers.length > 0 ||
        Boolean(missingOcrModifier.value) || result.value.newMods.some(({ stats }) => stats.some(stat => stat.screenUncertain)))
      return diagnoseOcr(screenReading.value, captureFailure.value, serializedOcr.value,
        result.isErr() ? 'error' : needsReview ? 'modifiers' : 'complete')
    })

    const preferredWidth = computed(() => 28.75 * AppConfig().fontSize)
    const viewport = computed(() => ({
      x: window.screenX,
      y: window.screenY,
      width: wm.size.value.width,
      height: wm.size.value.height
    }))
    const placement = computed(() => pricePanelPlacement(viewport.value, checkPosition.value.x,
      preferredWidth.value, wm.poePanelWidth.value, screenReading.value?.tooltipBounds))
    const browserPanelWidth = computed(() => Math.min(preferredWidth.value, wm.size.value.width))
    const showSidecar = computed(() => {
      const tooltip = screenReading.value?.tooltipBounds
      if (!tooltip) return true
      const { x, width } = viewport.value
      const { side, inset, width: panelWidth } = placement.value
      const innerEdge = side === 'stash' ? x + inset + panelWidth : x + width - inset - panelWidth
      const room = side === 'stash' ? tooltip.x - innerEdge : innerEdge - (tooltip.x + tooltip.width)
      return room >= 24 * AppConfig().fontSize
    })

    MainProcess.onEvent('MAIN->CLIENT::item-text', (e) => {
      if (e.target !== 'price-check') return

      closeBrowser()
      checkPosition.value = e.position
      advancedCheck.value = e.focusOverlay
      const screen = e.screenItem !== undefined ? parseScreenRead(e.screenItem, e.retryScreenItem) : undefined
      screenReading.value = screen?.selected
      retryReading.value = screen?.selected === e.retryScreenItem ? e.screenItem ?? undefined : e.retryScreenItem
      diagnosticStatus.value = ''
      resetReportDelivery()
      automaticRequestId = undefined
      automaticDelivery.value = undefined
      missingOcrModifier.value = undefined
      reportItemName.value = ''
      reportModifierName.value = ''
      captureFailure.value = e.captureFailure
      scanDiagnostics.value = {
        scan: e.scan,
        retryScan: e.retryScan,
        captureId: e.captureId,
        selectedRetry: screen?.selected === null
          ? Boolean(e.retryScan && (!e.scan || (!e.scan.candidate && e.retryScan.candidate)))
          : Boolean(e.retryScreenItem && screen?.selected === e.retryScreenItem)
      }
      serializedOcr.value = screen?.raw ?? ''
      reportImage.value = undefined
      reportPicker.value = false
      reportRevision.value++

      if (Host.isElectron && !e.focusOverlay) {
        const { side, inset, width } = placement.value
        const screenX = window.screenX + (side === 'stash' ? inset : wm.size.value.width - inset - width)
        MainProcess.sendEvent({
          name: 'OVERLAY->MAIN::track-area',
          payload: {
            holdKey: props.config.hotkeyHold,
            closeThreshold: 2.5 * AppConfig().fontSize,
            from: e.position,
            area: {
              x: screenX,
              y: window.screenY,
              width,
              height: wm.size.value.height
            },
            dpr: window.devicePixelRatio
          }
        })
      }
      wm.show(props.config.wmId)

      const itemText = screen?.raw ?? e.clipboard
      item.value = (e.item ? ok(e.item as ParsedItem) : screen?.parsed ?? parseClipboard(itemText))
        .andThen(item => (
          (item.category === ItemCategory.Sentinel && item.rarity !== ItemRarity.Unique))
          ? err('item.unknown')
          : ok(item))
        .mapErr(err => ({
          name: screen?.selected === null ? 'item.screen_read_error' : err,
          message: e.screenItem !== undefined ? 'item.screen_read_error_help' : `${err}_help`,
          rawText: itemText || (e.screenItem &&
            [e.screenItem.title, e.screenItem.baseType, ...e.screenItem.lines].filter(Boolean).join('\n')) || e.clipboard
        }))

      if (item.value.isOk()) {
        if (e.missingOcrModifier && !item.value.value.newMods.some(({ stats }) =>
          stats.some(stat => stat.stat.ref === e.missingOcrModifier))) {
          missingOcrModifier.value = e.missingOcrModifier
        }
        queuePricesFetch()
      }
      if (Host.ocrReportsAvailable && props.config.sendOcrReports === true) {
        const report = currentOcrReport()
        if (report) {
          automaticRequestId = crypto.randomUUID()
          Host.sendEvent({ name: 'OVERLAY->MAIN::ocr-failure-report', payload: { ...report, requestId: automaticRequestId } })
        }
      }
    })

    function currentOcrReport (manual = false): OcrFailureReport | undefined {
      const frame = screenReading.value
      const result = item.value
      if (frame === undefined || !result) return
      if (!manual && result.isErr() && isStashQualityList(frame)) return
      const stage = manual && result.isOk() ? 'modifiers' : diagnosticStage.value
      const error = result.isErr() ? result.error.name : stage === 'modifiers' ? 'item.unknown_modifiers' : undefined
      if (!error) return
      const unknown = result.isOk() ? result.value.unknownModifiers.map(mod => mod.text) : []
      const reportedModifier = manual ? reportModifierName.value.trim() : ''
      if (reportedModifier && !unknown.includes(reportedModifier)) unknown.unshift(reportedModifier)
      const uncertain = result.isOk() ? result.value.newMods.flatMap(({ stats }) =>
        stats.filter(stat => stat.screenUncertain).map(stat => stat.stat.ref)) : []
      const modifierFailure = unknown.length && uncertain.length ? 'mixed-modifiers'
        : unknown.length ? 'unrecognized-modifiers' : uncertain.length ? 'uncertain-values'
          : missingOcrModifier.value ? 'suspected-missing-modifier' : undefined
      const missing = missingOcrModifier.value ? [missingOcrModifier.value] : []
      return {
        error,
        screen: frame,
        otherFrame: retryReading.value,
        captureFailure: captureFailure.value,
        stage,
        modifierFailure,
        unreadableModifiers: modifierFailure ? [...new Set([...unknown, ...uncertain, ...missing])] : undefined,
        ...scanDiagnostics.value
      }
    }

    function updateReportImage (image?: OcrReportImage) {
      reportImage.value = image
      if (image && reportDelivery.value !== 'sending') resetReportDelivery()
    }

    function setReportPicker (active: boolean) {
      reportPicker.value = active
    }

    function resetReportDelivery () {
      window.clearTimeout(reportTimer)
      requestId = undefined
      reportDelivery.value = undefined
    }

    const deliveryListener = Host.onEvent('MAIN->OVERLAY::ocr-report-delivery', (response) => {
      if (response.requestId === automaticRequestId) {
        automaticRequestId = undefined
        automaticDelivery.value = response.status
        return
      }
      if (!requestId || response.requestId !== requestId) return
      resetReportDelivery()
      reportDelivery.value = response.status
    })
    onBeforeUnmount(() => {
      deliveryListener.abort()
      resetReportDelivery()
    })

    function sendErrorReport () {
      const report = currentOcrReport(true)
      if (!report || !canSendReport.value || reportSendDisabled.value) return
      requestId = crypto.randomUUID()
      reportDelivery.value = 'sending'
      reportTimer = window.setTimeout(() => {
        resetReportDelivery()
        reportDelivery.value = 'failed'
      }, 13000)
      try {
        Host.sendEvent({
          name: 'OVERLAY->MAIN::submit-ocr-report',
          payload: {
            requestId,
            report: {
              ...report,
              reportedItem: reportItemName.value.trim() || undefined,
              attachment: reportImage.value
            }
          }
        })
      } catch {
        resetReportDelivery()
        reportDelivery.value = 'failed'
      }
    }

    function diagnosticText (includeImage = false) {
      const parsed = item.value
      if (!parsed) return
      const report = includeImage ? currentOcrReport(true) : undefined
      const result = parsed.isOk() ? {
        name: parsed.value.info.name,
        unknownModifiers: parsed.value.unknownModifiers,
        uncertainModifiers: parsed.value.newMods.flatMap(({ info, stats }) => stats
          .filter(stat => stat.screenUncertain)
          .map(stat => ({ text: stat.stat.ref, type: info.type, value: stat.roll?.value })))
      } : { error: parsed.error.name }
      function diagnosticFrame (reading?: ScreenItem | null) {
        if (!reading) return reading
        const frame = { ...reading }
        delete frame.tooltipBounds
        return frame
      }
      return JSON.stringify({
        schemaVersion: 1,
        version: MainProcess.version.value,
        source: screenReading.value === undefined ? 'clipboard' : 'screen',
        captureFailure: captureFailure.value,
        scan: scanDiagnostics.value.scan,
        retryScan: scanDiagnostics.value.retryScan,
        stage: report?.stage ?? diagnosticStage.value,
        reportedItem: reportItemName.value.trim() || undefined,
        unreadableModifiers: report?.unreadableModifiers,
        attachment: includeImage ? reportImage.value : undefined,
        screen: diagnosticFrame(screenReading.value),
        otherFrame: diagnosticFrame(retryReading.value),
        result
      }, null, 2)
    }

    function saveErrorReport () {
      const diagnostic = diagnosticText(true)
      if (!diagnostic) return
      const file = new Blob([diagnostic], { type: 'application/json' })
      const url = URL.createObjectURL(file)
      const link = document.createElement('a')
      link.href = url
      link.download = 'staton-error-' + new Date().toISOString().replace(/[:.]/g, '-') + '.json'
      link.click()
      window.setTimeout(() => URL.revokeObjectURL(url), 10000)
    }

    async function copyDiagnostic () {
      const parsed = item.value
      const diagnostic = diagnosticText()
      if (!diagnostic) return
      try {
        await navigator.clipboard.writeText(diagnostic)
        if (item.value === parsed) diagnosticStatus.value = 'item.ocr_diagnostic_copied'
      } catch {
        if (item.value === parsed) diagnosticStatus.value = 'item.ocr_diagnostic_copy_failed'
      }
    }

    function handleIdentification (identified: ParsedItem) {
      item.value = ok(identified)
    }

    MainProcess.onEvent('MAIN->OVERLAY::hide-exclusive-widget', () => {
      wm.hide(props.config.wmId)
    })

    watch(() => props.config.wmWants, (state) => {
      if (state === 'hide') {
        reportPicker.value = false
        reportImage.value = undefined
        reportRevision.value++
        resetReportDelivery()
        closeBrowser()
      }
    })

    const leagues = useLeagues()
    const title = computed(() => leagues.selectedId.value || 'League')
    const stableOrbCost = computed(() => (xchgRate.value) ? Math.round(xchgRate.value) : null)
    const isBrowserShown = computed(() => props.config.wmFlags.includes('has-browser'))
    const overlayKey = computed(() => AppConfig().overlayKey)
    const showCheckPos = computed(() => wm.active.value && props.config.showCursor)
    const isLeagueSelected = computed(() => Boolean(leagues.selectedId.value))
    const clickPosition = computed(() => isBrowserShown.value ? 'inventory' : placement.value.side)

    watch([isBrowserShown, reportPicker], ([isShown, pickingImage]) => {
      if (isShown || pickingImage) {
        wm.setFlag(props.config.wmId, 'hide-on-blur', false)
        wm.setFlag(props.config.wmId, 'invisible-on-blur', true)
      } else {
        wm.setFlag(props.config.wmId, 'invisible-on-blur', false)
        wm.setFlag(props.config.wmId, 'hide-on-blur', true)
      }
    })

    watch(leagues.error, (value) => {
      if (value === null) {
        closeBrowser()
      }
    })

    function closePriceCheck () {
      if (isBrowserShown.value || !Host.isElectron) {
        wm.hide(props.config.wmId)
      } else {
        Host.sendEvent({ name: 'OVERLAY->MAIN::focus-game', payload: undefined })
      }
    }

    function openLeagueSelection () {
      const settings = wm.widgets.value.find(w => w.wmType === 'settings')!
      wm.setFlag(settings.wmId, `settings::widget=${props.config.wmId}`, true)
      wm.show(settings.wmId)
    }

    const iframeEl = shallowRef<HTMLIFrameElement | null>(null)

    function showBrowser (url: string) {
      wm.setFlag(props.config.wmId, 'has-browser', true)
      nextTick(() => {
        iframeEl.value!.src = url
      })
    }

    function closeBrowser () {
      wm.setFlag(props.config.wmId, 'has-browser', false)
    }

    provide<(url: string) => void>('builtin-browser', showBrowser)

    const { t } = useI18n()

    return {
      t,
      clickPosition,
      placement,
      browserPanelWidth,
      showSidecar,
      isBrowserShown,
      iframeEl,
      closePriceCheck,
      title,
      stableOrbCost,
      xchgRateLoading,
      showCheckPos,
      checkPosition,
      item,
      screenReading,
      diagnosticStatus,
      reportItemName,
      reportModifierName,
      reportRevision,
      updateReportImage,
      setReportPicker,
      copyDiagnostic,
      saveErrorReport,
      sendErrorReport,
      visibleReportDelivery,
      canSendReport,
      reportSendDisabled,
      advancedCheck,
      handleIdentification,
      overlayKey,
      isLeagueSelected,
      openLeagueSelection
    }
  }
})
</script>

<style scoped>
.staton-panel {
  width: 28.75rem;
  border: 1px solid #5b4438;
  border-radius: 0.65rem;
  overflow: hidden;
}

.staton-header {
  min-height: 2.65rem;
  flex: none;
  display: flex;
  align-items: center;
  gap: 0.6rem;
  padding: 0.35rem 0.6rem;
  background: #1a1512;
  border-bottom: 1px solid #5b4438;
  color: #d9ad96;
}

.staton-identity {
  display: flex;
  flex: 0 1 auto;
  min-width: 0;
  align-items: center;
  gap: 0.45rem;
  margin-right: auto;
  color: #f1e3d9;
}

.staton-identity img {
  flex: none;
  width: 1.5rem;
  height: 1.5rem;
}

.staton-identity strong {
  overflow: hidden;
  white-space: nowrap;
  text-overflow: ellipsis;
}

.staton-league,
.staton-close {
  padding: 0.2rem 0.4rem;
  border-radius: 0.3rem;
}

.staton-league {
  border: 1px solid #664c3e;
}

.staton-league:hover,
.staton-close:hover {
  color: #f5d7c5;
  background: #3b2c25;
}
</style>
