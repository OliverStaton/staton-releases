export interface HostConfig {
  shortcuts: ShortcutAction[]
  restoreClipboard: boolean
  clientLog: string | null
  gameConfig: string | null
  stashScroll: boolean
  overlayKey: string
  logKeys: boolean
  windowTitle: string
  language: string
  sendOcrReports?: boolean
  sendOcrReportImages?: boolean
}

export interface ShortcutAction {
  shortcut: string
  keepModKeys?: true
  action: {
    type: 'copy-item'
    focusOverlay?: boolean
    target: string
  } | {
    type: 'ocr-text'
    target: 'heist-gems'
  } | {
    type: 'trigger-event'
    target: string
  } | {
    type: 'stash-search'
    text: string
  } | {
    type: 'toggle-overlay'
  } | {
    type: 'paste-in-chat'
    text: string
    send: boolean
  } | {
    type: 'test-only'
  }
}

export type UpdateInfo =
  {
    state: 'initial' | 'checking-for-update'
  } | {
    state: 'update-available'
    version: string
    releaseUrl: string
    canInstall: boolean
    installStatus?: 'downloading' | 'error'
  } | {
    state: 'update-not-available' | 'error'
    checkedAt: number
  }

export interface HostState {
  contents: string | null
  version: string
  updater: UpdateInfo
  cloud: boolean
  ocrReportsAvailable: boolean
}

export interface OcrFailureReport {
  error: string
  screen: ScreenItem | null
  otherFrame?: ScreenItem
  captureFailure?: OcrCaptureFailure
  stage?: OcrDiagnosticStage
  unreadableModifiers?: string[]
  modifierFailure?: 'unrecognized-modifiers' | 'uncertain-values' | 'mixed-modifiers' | 'suspected-missing-modifier'
  reportedItem?: string
  scan?: OcrScanDiagnostic
  retryScan?: OcrScanDiagnostic
  captureId?: string
  selectedRetry?: boolean
  attachment?: OcrReportImage
}

export interface OcrReportImage {
  jpeg: string
  width: number
  height: number
  pointerX?: number
  pointerY?: number
  kind?: 'tooltip' | 'near-cursor'
}

export interface OcrScanDiagnostic {
  frameWidth: number
  frameHeight: number
  pointerX: number
  pointerY: number
  titleBands: number
  cropRows?: number | null
  fullRows?: number | null
  retryRows?: number | null
  contrastRows?: number | null
  candidate?: { x: number; y: number; width: number; height: number } | null
}

export type OcrReportDelivery = 'sent' | 'already-sent' | 'rate-limited' | 'unavailable' | 'failed'
export type OcrCaptureFailure = 'focus-changed' | 'pointer-outside' | 'no-text' | 'no-tooltip' |
  'capture-unavailable' | 'capture-helper-unavailable' | 'capture-busy' | 'capture-timeout' | 'capture-helper-error'
export type OcrDiagnosticStage = 'capture' | 'tooltip' | 'ocr' | 'title' | 'catalogue' | 'parser' | 'modifiers' | 'complete'

export type IpcEvent =
  // events that have meaning only in Overlay mode:
  IpcOverlayAttached |
  IpcFocusChange |
  IpcVisibility |
  IpcFocusGame |
  IpcHideExclusiveWidget |
  IpcTrackArea |
  // events used by any type of Client:
  IpcSaveConfig |
  IpcUpdaterState |
  IpcGameLog |
  IpcClientIsActive |
  IpcLogEntry |
  IpcHostConfig |
  IpcWidgetAction |
  IpcShortcutStatus |
  IpcShortcutFeedback |
  IpcItemText |
  IpcOcrText |
  Event<'OVERLAY->MAIN::ocr-failure-report', OcrFailureReport & { requestId?: string }> |
  Event<'OVERLAY->MAIN::submit-ocr-report', { requestId: string; report: OcrFailureReport }> |
  Event<'MAIN->OVERLAY::ocr-report-delivery', { requestId: string; status: OcrReportDelivery }> |
  IpcConfigChanged |
  IpcUserAction

export type IpcEventPayload<Name extends IpcEvent['name'], T extends IpcEvent = IpcEvent> =
  T extends { name: Name, payload: infer P } ? P : never

type IpcOverlayAttached =
  Event<'MAIN->OVERLAY::overlay-attached'>

type IpcFocusChange =
  Event<'MAIN->OVERLAY::focus-change', {
    game: boolean
    overlay: boolean
    usingHotkey: boolean
  }>

type IpcVisibility =
  Event<'MAIN->OVERLAY::visibility', {
    isVisible: boolean
  }>

type IpcFocusGame =
  Event<'OVERLAY->MAIN::focus-game'>

type IpcHideExclusiveWidget =
  Event<'MAIN->OVERLAY::hide-exclusive-widget'>

type IpcTrackArea =
  Event<'OVERLAY->MAIN::track-area', {
    holdKey: string
    closeThreshold: number
    from: { x: number, y: number }
    area: { x: number, y: number, width: number, height: number }
    dpr: number
  }>

type IpcHostConfig =
  Event<'CLIENT->MAIN::update-host-config', HostConfig>

type IpcClientIsActive =
  Event<'CLIENT->MAIN::used-recently', {
    isOverlay: boolean
  }>

type IpcSaveConfig =
  Event<'CLIENT->MAIN::save-config', {
    contents: string
    isTemporary: boolean
  }>

type IpcConfigChanged =
  Event<'MAIN->CLIENT::config-changed', {
    contents: string
  }>

type IpcLogEntry =
  Event<'MAIN->CLIENT::log-entry', {
    message: string
  }>

type IpcWidgetAction =
  Event<'MAIN->CLIENT::widget-action', {
    target: string
  }>

export interface ScreenItem {
  kind: 'currency' | 'unique' | 'rare' | 'magic' | 'gem' | 'viscera' | 'other'
  title: string
  alternateTitle?: string | null
  targetedTitle?: string | null
  baseType?: string | null
  alternateBaseType?: string | null
  lines: string[]
  alternateLines?: Array<string | null>
  targetedLines?: Array<string | null> | null
  sectionStarts?: boolean[] | null
  // Cropped OCR words with dim edges removed. An empty entry marks a wholly dim line.
  foregroundLines?: Array<string | null>
  linesBeforeRequirements?: number | null
  paleBlueLines?: boolean[]
  fracturedLines?: boolean[] | null
  foulbornLines?: boolean[] | null
  retrySuggested?: boolean
  sixLinked?: true | null
  tooltipBounds?: { x: number; y: number; width: number; height: number }
}

type IpcItemText =
  Event<'MAIN->CLIENT::item-text', {
    target: string
    clipboard: string
    item?: unknown
    screenItem?: ScreenItem | null
    retryScreenItem?: ScreenItem
    missingOcrModifier?: string
    captureFailure?: OcrCaptureFailure
    scan?: OcrScanDiagnostic
    retryScan?: OcrScanDiagnostic
    captureId?: string
    position: { x: number, y: number }
    focusOverlay: boolean
  }>

type IpcOcrText =
  Event<'MAIN->CLIENT::ocr-text', {
    target: string
    pressTime: number
    ocrTime: number
    paragraphs: string[]
    fromScreen?: boolean
  }>

type IpcShortcutStatus = Event<'MAIN->CLIENT::shortcut-status', { unavailable: string[] }>

type IpcShortcutFeedback = Event<'MAIN->CLIENT::shortcut-feedback',
  { kind: 'stash'; text: string } | { kind: 'no-item' | 'no-rewards' | 'chat_focus' | 'chat_layout' |
    'chat_invalid' | 'chat_held' | 'chat_input' | 'chat_busy' }>

type IpcGameLog =
  Event<'MAIN->CLIENT::game-log', {
    lines: string[]
  }>

type IpcUpdaterState =
  Event<'MAIN->CLIENT::updater-state', UpdateInfo>

// Hotkeyable actions are defined in `ShortcutAction`.
// Actions below are triggered by user interaction with the UI.
type IpcUserAction =
  Event<'CLIENT->MAIN::user-action', {
    action: 'check-for-update' | 'install-update' | 'quit'
  } | {
    action: 'stash-search'
    text: string
  }>

interface Event<TName extends string, TPayload = undefined> {
  name: TName
  payload: TPayload
}
