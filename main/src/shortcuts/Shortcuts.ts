import { screen, globalShortcut, clipboard } from 'electron'
import { uIOhook, UiohookKey, UiohookWheelEvent } from 'uiohook-napi'
import { BOOSTEROID_BIND_KEY, KeyToCode, isModKey, keyboardShortcut, mergeTwoHotkeys, shortcutIssue, shortcutToElectron } from '../../../ipc/KeyToCode'
import { typeInChat, stashSearch } from './text-box'
import { WidgetAreaTracker } from '../windowing/WidgetAreaTracker'
import { HostClipboard } from './HostClipboard'
import { OcrWorker } from '../vision/link-main'
import type { IpcEventPayload, ShortcutAction } from '../../../ipc/types'
import type { Logger } from '../RemoteLogger'
import type { OverlayWindow } from '../windowing/OverlayWindow'
import type { GameWindow } from '../windowing/GameWindow'
import type { GameConfig } from '../host-files/GameConfig'
import type { ServerEvents } from '../server'

type UiohookKeyT = keyof typeof UiohookKey
const UiohookToName = Object.fromEntries(Object.entries(UiohookKey).map(([k, v]) => ([v, k])))

export class Shortcuts {
  private actions = new Map<string, ShortcutAction>()
  private stashScroll = false
  private logKeys = false
  private areaTracker: WidgetAreaTracker
  private clipboard: HostClipboard
  private registeredShortcuts = new Set<string>()
  private cloudReading = false
  private cloudTyping = false
  private invalidShortcuts: string[] = []
  private cloudHeldKeys = new Set<number>()

  static async create (
    logger: Logger,
    overlay: OverlayWindow,
    poeWindow: GameWindow,
    gameConfig: GameConfig,
    server: ServerEvents,
    bindUnavailable = false
  ) {
    const ocrWorker = await OcrWorker.create()
    const shortcuts = new Shortcuts(logger, overlay, poeWindow, gameConfig, server, ocrWorker, bindUnavailable)
    return shortcuts
  }

  private constructor (
    private logger: Logger,
    private overlay: OverlayWindow,
    private poeWindow: GameWindow,
    private gameConfig: GameConfig,
    private server: ServerEvents,
    private ocrWorker: OcrWorker,
    private bindUnavailable: boolean
  ) {
    this.areaTracker = new WidgetAreaTracker(server, overlay)
    this.clipboard = new HostClipboard(logger)

    this.poeWindow.on('active-change', (isActive) => {
      process.nextTick(() => {
        if (isActive === this.poeWindow.isActive) {
          if (isActive) {
            this.register()
          } else {
            this.unregister()
          }
        }
      })
    })

    this.server.onEventAnyClient('CLIENT->MAIN::user-action', (e) => {
      if (e.action !== 'stash-search') return
      if (this.poeWindow.cloud) this.copyCloudStash(e.text)
      else stashSearch(e.text, this.clipboard, this.overlay)
    })

    uIOhook.on('keydown', (e) => {
      if (!this.logKeys || this.cloudTyping) return
      const pressed = eventToString(e)
      this.logger.write(`debug [Shortcuts] Keydown ${pressed}`)
    })
    uIOhook.on('keyup', (e) => {
      const released = UiohookToName[e.keycode]
      // The hook reports physical codes, which can differ from logical letters on AZERTY.
      if (/^[A-Z]$/.test(released)) {
        for (const key of this.cloudHeldKeys) {
          if (/^[A-Z]$/.test(UiohookToName[key])) this.cloudHeldKeys.delete(key)
        }
      } else {
        this.cloudHeldKeys.delete(e.keycode)
      }
      if (!this.logKeys || this.cloudTyping) return
      this.logger.write(`debug [Shortcuts] Keyup ${UiohookToName[e.keycode] || 'not_supported_key'}`)
    })

    uIOhook.on('wheel', (e) => {
      if (this.poeWindow.cloud || !e.ctrlKey || !this.poeWindow.isActive || !this.stashScroll) return

      if (!isStashArea(e, this.poeWindow)) {
        if (e.rotation > 0) {
          uIOhook.keyTap(UiohookKey.ArrowRight)
        } else if (e.rotation < 0) {
          uIOhook.keyTap(UiohookKey.ArrowLeft)
        }
      }
    })
  }

  updateActions (
    actions: ShortcutAction[],
    stashScroll: boolean,
    logKeys: boolean,
    restoreClipboard: boolean,
    language: string
  ) {
    this.stashScroll = stashScroll
    this.logKeys = logKeys
    this.clipboard.updateOptions(restoreClipboard)
    this.ocrWorker.updateOptions(language)

    // Keep the overlay reachable with older profiles that contain duplicate bindings.
    const overlay = actions.filter(entry => entry.action.type === 'toggle-overlay')
    const other = actions.filter(entry => entry.action.type !== 'toggle-overlay')
    const used = new Set<string>()
    this.invalidShortcuts = []
    this.actions.clear()
    for (const entry of [...overlay, ...other]) {
      const issue = shortcutIssue(entry.shortcut, used, Boolean(this.poeWindow.cloud))
      if (issue) {
        this.invalidShortcuts.push(entry.shortcut)
        this.logger.write(`error [Shortcuts] "${entry.shortcut}": ${issue}.`)
      } else {
        this.actions.set(shortcutToElectron(entry.shortcut), entry)
      }
    }

    if (this.poeWindow.isActive) {
      this.register()
    }
  }

  private register () {
    if (this.cloudTyping) return
    const unavailable = [...this.invalidShortcuts]
    if (this.bindUnavailable) unavailable.push(BOOSTEROID_BIND_KEY)
    for (const accelerator of this.registeredShortcuts) {
      if (!this.actions.has(accelerator)) {
        globalShortcut.unregister(accelerator)
        this.registeredShortcuts.delete(accelerator)
      }
    }
    for (const [accelerator, entry] of this.actions) {
      if (this.registeredShortcuts.has(accelerator)) continue
      let isOk = false
      try {
        isOk = globalShortcut.register(accelerator, () => {
          const current = this.actions.get(accelerator)
          if (current) this.run(current)
        })
      } catch (error) {
        this.logger.write(`error [Shortcuts] ${String(error)}`)
      }
      if (!isOk) {
        unavailable.push(entry.shortcut)
        this.logger.write(`error [Shortcuts] Could not register "${entry.shortcut}".`)
      } else if (entry.action.type === 'test-only') {
        globalShortcut.unregister(accelerator)
      } else {
        this.registeredShortcuts.add(accelerator)
      }
    }
    this.server.sendEventTo('overlay', {
      name: 'MAIN->CLIENT::shortcut-status',
      payload: { unavailable: [...new Set(unavailable)] }
    })
  }

  private run (entry: ShortcutAction) {
    if (!this.poeWindow.isActive || this.cloudTyping) return
    if (this.logKeys) {
      this.logger.write(`debug [Shortcuts] Action type: ${entry.action.type}`)
    }
    if (this.poeWindow.cloud) {
      const name = entry.shortcut.split(' + ').at(-1) as UiohookKeyT
      const key = UiohookKey[name]
      if (this.cloudHeldKeys.has(key)) return
      this.cloudHeldKeys.add(key)
      this.runCloud(entry.action, name)
      return
    }

    if (entry.keepModKeys) {
      const nonModKey = entry.shortcut.split(' + ').filter(key => !isModKey(key))[0]
      uIOhook.keyToggle(UiohookKey[nonModKey as UiohookKeyT], 'up')
    } else {
      entry.shortcut.split(' + ').reverse().forEach(key => { uIOhook.keyToggle(UiohookKey[key as UiohookKeyT], 'up') })
    }

    if (entry.action.type === 'toggle-overlay') {
      this.areaTracker.removeListeners()
      this.overlay.toggleActiveState()
    } else if (entry.action.type === 'paste-in-chat') {
      typeInChat(entry.action.text, entry.action.send, this.clipboard)
    } else if (entry.action.type === 'trigger-event') {
      this.server.sendEventTo('broadcast', {
        name: 'MAIN->CLIENT::widget-action',
        payload: { target: entry.action.target }
      })
    } else if (entry.action.type === 'stash-search') {
      stashSearch(entry.action.text, this.clipboard, this.overlay)
    } else if (entry.action.type === 'copy-item') {
      const { action } = entry

      const pressPosition = screen.getCursorScreenPoint()

      this.clipboard.readItemText()
        .then(clipboard => {
          this.areaTracker.removeListeners()
          this.server.sendEventTo('last-active', {
            name: 'MAIN->CLIENT::item-text',
            payload: { target: action.target, clipboard, position: pressPosition, focusOverlay: Boolean(action.focusOverlay) }
          })
          if (action.focusOverlay && this.overlay.wasUsedRecently) {
            this.overlay.assertOverlayActive()
          }
        }).catch(() => {})

      pressKeysToCopyItemText(
        (entry.keepModKeys) ? entry.shortcut.split(' + ').filter(key => isModKey(key)) : undefined,
        this.gameConfig.showModsKey
      )
    } else if (entry.action.type === 'ocr-text' && entry.action.target === 'heist-gems') {
      if (process.platform !== 'win32') return

      const { action } = entry
      const pressTime = Date.now()
      const imageData = this.poeWindow.screenshot()
      this.ocrWorker.findHeistGems({
        width: this.poeWindow.bounds.width,
        height: this.poeWindow.bounds.height,
        data: imageData
      }).then(result => {
        this.server.sendEventTo('last-active', {
          name: 'MAIN->CLIENT::ocr-text',
          payload: {
            target: action.target,
            pressTime,
            ocrTime: result.elapsed,
            paragraphs: result.recognized.map(p => p.text)
          }
        })
      }).catch(() => {})
    }
  }

  private runCloud (action: ShortcutAction['action'], key: UiohookKeyT) {
    switch (action.type) {
      case 'toggle-overlay':
        this.areaTracker.removeListeners()
        this.overlay.toggleActiveState()
        break
      case 'trigger-event':
        this.server.sendEventTo('overlay', {
          name: 'MAIN->CLIENT::widget-action',
          payload: { target: action.target }
        })
        break
      case 'paste-in-chat':
        void this.sendCloudChat(action.text, action.send, KeyToCode[key as keyof typeof KeyToCode] ?? 0)
        break
      case 'stash-search':
        this.copyCloudStash(action.text)
        break
      case 'copy-item':
      case 'ocr-text':
        void this.readCloud(action, KeyToCode[key as keyof typeof KeyToCode] ?? 0)
        break
    }
  }

  private copyCloudStash (text: string) {
    if (!text.trim()) return
    clipboard.writeText(text)
    this.cloudFeedback({ kind: 'stash', text })
  }

  private async sendCloudChat (text: string, submit: boolean, trigger: number) {
    const cloud = this.poeWindow.cloud
    if (!cloud) return
    if (this.cloudReading) {
      this.cloudFeedback({ kind: 'chat_busy' })
      return
    }
    this.cloudTyping = true
    // Suspend bindable characters during typing, keeping function keys registered.
    this.unregister(accelerator => {
      const key = this.actions.get(accelerator)?.shortcut.split(' + ').at(-1) as keyof typeof KeyToCode
      const code = KeyToCode[key]
      return code === 32 || (code >= 48 && code <= 90) || (code >= 186 && code <= 222)
    })
    try {
      const result = await cloud.sendChat(text, submit, trigger)
      if (result !== 'ok') this.cloudFeedback({ kind: `chat_${result}` })
    } catch (error) {
      this.logger.write(`warn [Boosteroid Chat] ${String(error)}`)
      this.cloudFeedback({ kind: 'chat_input' })
    } finally {
      this.cloudTyping = false
      if (this.poeWindow.isActive) this.register()
    }
  }

  private cloudFeedback (payload: IpcEventPayload<'MAIN->CLIENT::shortcut-feedback'>) {
    this.server.sendEventTo('overlay', { name: 'MAIN->CLIENT::shortcut-feedback', payload })
  }

  private async readCloud (action: Extract<ShortcutAction['action'], { type: 'copy-item' | 'ocr-text' }>, trigger: number) {
    const cloud = this.poeWindow.cloud
    if (!cloud || this.cloudReading || !this.poeWindow.isActive) return
    this.cloudReading = true
    const position = screen.getCursorScreenPoint()
    const handle = cloud.current?.handle
    const pressTime = Date.now()
    try {
      if (action.type === 'ocr-text') {
        const paragraphs = await this.overlay.captureBehindOverlay(() => cloud.readText(position))
        if (!this.poeWindow.isActive || cloud.current?.handle !== handle) return
        this.server.sendEventTo('overlay', {
          name: 'MAIN->CLIENT::ocr-text',
          payload: {
            target: action.target, pressTime, ocrTime: Date.now() - pressTime,
            paragraphs: paragraphs ?? [], fromScreen: true
          }
        })
        return
      }
      const { first: screenItem, retry: retryScreenItem, missingOcrModifier, captureFailure, scan, retryScan, captureId } =
        await this.overlay.captureBehindOverlay(async () =>
        action.target === 'price-check'
          ? cloud.readItemWithRetry(position, trigger)
          : { first: await cloud.readItem(position), retry: undefined, captureFailure: undefined,
              missingOcrModifier: undefined, scan: undefined, retryScan: undefined, captureId: undefined })
      if (!this.poeWindow.isActive || cloud.current?.handle !== handle) return
      if (!screenItem && action.target !== 'price-check') {
        this.cloudFeedback({ kind: 'no-item' })
        return
      }
      const focusOverlay = Boolean(action.focusOverlay)
      this.areaTracker.removeListeners()
      if (focusOverlay) this.overlay.assertOverlayActive()
      this.server.sendEventTo('overlay', {
        name: 'MAIN->CLIENT::item-text',
        payload: { target: action.target, clipboard: '', screenItem: screenItem ?? null, retryScreenItem, missingOcrModifier, captureFailure,
          scan, retryScan, captureId, position, focusOverlay }
      })
    } catch (error) {
      this.logger.write(`warn [Boosteroid OCR] ${String(error)}`)
      if (this.poeWindow.isActive && cloud.current?.handle === handle) {
        this.cloudFeedback({ kind: action.type === 'ocr-text' ? 'no-rewards' : 'no-item' })
      }
    } finally {
      this.cloudReading = false
    }
  }

  private unregister (matches: (accelerator: string) => boolean = () => true) {
    for (const accelerator of this.registeredShortcuts) {
      if (matches(accelerator)) {
        globalShortcut.unregister(accelerator)
        this.registeredShortcuts.delete(accelerator)
      }
    }
  }
}

function pressKeysToCopyItemText (pressedModKeys: string[] = [], showModsKey: string) {
  // 3.29: Copying an item's text now always copies the advanced description format.
  showModsKey = 'Ctrl'

  let keys = mergeTwoHotkeys('Ctrl + C', showModsKey).split(' + ')
  keys = keys.filter(key => key !== 'C')
  if (process.platform !== 'darwin') {
    // On non-Mac platforms, don't toggle keys that are already being pressed.
    //
    // For unknown reasons, we need to toggle pressed keys on Mac for advanced
    // mod descriptions to be copied. You can test this by setting the shortcut
    // to "Alt + any letter". They'll work with this line, but not if it's
    // commented out.
    keys = keys.filter(key => !pressedModKeys.includes(key))
  }

  for (const key of keys) {
    uIOhook.keyToggle(UiohookKey[key as UiohookKeyT], 'down')
  }

  // finally press `C` to copy text
  uIOhook.keyTap(UiohookKey.C)

  keys.reverse()
  for (const key of keys) {
    uIOhook.keyToggle(UiohookKey[key as UiohookKeyT], 'up')
  }
}

function isStashArea (mouse: UiohookWheelEvent, poeWindow: GameWindow): boolean {
  if (!poeWindow.bounds ||
      mouse.x > (poeWindow.bounds.x + poeWindow.uiSidebarWidth)) return false

  return (mouse.y > (poeWindow.bounds.y + poeWindow.bounds.height * 154 / 1600) &&
          mouse.y < (poeWindow.bounds.y + poeWindow.bounds.height * 1192 / 1600))
}

function eventToString (e: { keycode: number, ctrlKey: boolean, altKey: boolean, shiftKey: boolean }) {
  const key = UiohookToName[e.keycode]
  return key ? keyboardShortcut(key, e.ctrlKey, e.shiftKey, e.altKey) : 'not_supported_key'
}
