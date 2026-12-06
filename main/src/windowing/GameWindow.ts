import { screen, type BrowserWindow, type Rectangle } from 'electron'
import { EventEmitter } from 'events'
import { OverlayController, AttachEvent } from 'electron-overlay-window'
import type { CloudDesktop } from './CloudDesktop'

export interface GameWindow {
  on(event: 'active-change', listener: (isActive: boolean) => void): this
  on(event: 'cloud-attach', listener: (hasAccess?: boolean) => void): this
}
export class GameWindow extends EventEmitter {
  private _isActive = false
  private _isTracking = false
  private cloudBounds: Rectangle = { x: 0, y: 0, width: 0, height: 0 }
  private cloudHandle?: string
  private overlay?: BrowserWindow

  get bounds () { return this.cloud ? this.cloudBounds : OverlayController.targetBounds }

  get isActive () { return this._isActive }

  set isActive (active: boolean) {
    if (this.isActive !== active) {
      this._isActive = active
      this.emit('active-change', this._isActive)
    }
  }

  get uiSidebarWidth () {
    // sidebar is 370px at 800x600
    const ratio = 370 / 600
    return Math.round(this.bounds.height * ratio)
  }

  constructor (readonly cloud?: CloudDesktop) {
    super()
  }

  attach (window: BrowserWindow | undefined, title: string) {
    if (!this._isTracking) {
      this._isTracking = true
      if (this.cloud) {
        this.overlay = window
        const update = () => this.updateCloudWindow()
        this.cloud.on('change', update)
        update()
        return
      }
      OverlayController.events.on('focus', () => { this.isActive = true })
      OverlayController.events.on('blur', () => { this.isActive = false })
      OverlayController.attachByTitle(window, title, { hasTitleBarOnMac: true })
    }
  }

  onAttach (cb: (hasAccess: boolean | undefined) => void) {
    if (this.cloud) {
      this.on('cloud-attach', cb)
      return
    }
    OverlayController.events.on('attach', (e: AttachEvent) => {
      cb(e.hasAccess)
    })
  }

  screenshot () {
    return OverlayController.screenshot()
  }

  activateOverlay () {
    if (!this.cloud) {
      OverlayController.activateOverlay()
      return
    }
    if (!this.overlay || this.overlay.isDestroyed()) return
    this.overlay.setIgnoreMouseEvents(false)
    this.overlay.focus()
  }

  focusTarget () {
    if (!this.cloud) {
      OverlayController.focusTarget()
      return
    }
    const window = this.overlay
    if (!window || window.isDestroyed()) return
    window.setIgnoreMouseEvents(true)
    const handle = this.cloudHandle
    if (handle) {
      this.cloud.focus(handle).then(() => {
        // A quick open and close can fall between two foreground watcher updates.
        if (this.cloudHandle === handle && !window.isDestroyed() && !window.isFocused()) {
          if (!window.isVisible()) window.showInactive()
          this.isActive = true
        }
      }).catch(() => {
        if (!window.isDestroyed() && window.isFocused()) window.hide()
      })
    }
  }

  private updateCloudWindow () {
    const window = this.overlay
    const current = this.cloud?.current ?? null
    if (!this.cloud || !window || window.isDestroyed()) return
    if (current && this.cloud.isTarget(current)) {
      const { x, y, width, height } = current
      const changed = this.cloudHandle !== current.handle
      this.cloudBounds = { x, y, width, height }
      this.cloudHandle = current.handle
      window.setBounds(screen.screenToDipRect(window, this.cloudBounds))
      window.setIgnoreMouseEvents(true)
      if (!window.isVisible()) window.showInactive()
      this.isActive = true
      if (changed) this.emit('cloud-attach')
    } else {
      this.isActive = false
      if (current?.pid !== process.pid && window.isVisible()) window.hide()
    }
  }
}
