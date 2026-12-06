'use strict'

import { app, BrowserWindow, dialog, globalShortcut, type MessageBoxOptions } from 'electron'
import { uIOhook } from 'uiohook-napi'
import os from 'node:os'
import path from 'node:path'
import { mkdirSync, readFileSync } from 'node:fs'
import { startServer, eventPipe, onEventFromOverlay, server } from './server'
import { Logger } from './RemoteLogger'
import { GameWindow } from './windowing/GameWindow'
import { OverlayWindow } from './windowing/OverlayWindow'
import { GameConfig } from './host-files/GameConfig'
import { Shortcuts } from './shortcuts/Shortcuts'
import { AppUpdater } from './AppUpdater'
import { openWindowsInstaller } from './UpdateInstaller'
import { AppTray } from './AppTray'
import { OverlayVisibility } from './windowing/OverlayVisibility'
import { GameLogWatcher } from './host-files/GameLogWatcher'
import { HttpProxy } from './proxy'
import { CloudDesktop } from './windowing/CloudDesktop'
import { createOcrReporter } from './OcrReporter'
import { BOOSTEROID_BIND_KEY, shortcutToElectron } from '../../ipc/KeyToCode'

const profile = process.env.POE_CAPTURE_PROFILE ||
  path.join(app.getPath('appData'), 'Staton poe trade')
mkdirSync(profile, { recursive: true })
app.setPath('userData', profile)

if (!app.requestSingleInstanceLock()) {
  app.exit()
}

if (process.platform !== 'darwin') {
  app.disableHardwareAcceleration()
}
app.enableSandbox()

let tray: AppTray

app.on('ready', async () => {
  const { statonUpdatesRepository, statonOcrReportsDsn } = JSON.parse(
    readFileSync(path.join(app.getAppPath(), 'package.json'), 'utf8').replace(/^\uFEFF/, '')
  ) as { statonUpdatesRepository?: unknown, statonOcrReportsDsn?: unknown }
  const reportOcrFailure = createOcrReporter(statonOcrReportsDsn, app.getVersion())
  let ocrReportsEnabled = false
  onEventFromOverlay('OVERLAY->MAIN::ocr-failure-report', async (report, reply) => {
    if (!report) return
    const status = ocrReportsEnabled
      ? await reportOcrFailure?.(report, false, cloud?.getReportImage(report.captureId, report.selectedRetry)) ?? 'unavailable'
      : 'unavailable'
    if (typeof report.requestId === 'string' && /^[a-f0-9-]{36}$/i.test(report.requestId)) {
      reply({ name: 'MAIN->OVERLAY::ocr-report-delivery', payload: { requestId: report.requestId, status } })
    }
  })
  onEventFromOverlay('OVERLAY->MAIN::submit-ocr-report', async (request, reply) => {
    if (!request?.report || typeof request.requestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(request.requestId)) return
    const report = request.report
    const status = await reportOcrFailure?.(report, true,
      report.attachment ?? cloud?.getReportImage(report.captureId, report.selectedRetry)) ?? 'unavailable'
    reply({ name: 'MAIN->OVERLAY::ocr-report-delivery', payload: { requestId: request.requestId, status } })
  })
  const installationFolder = process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Staton poe trade')
  const installedViaMsi = process.platform === 'win32' && process.arch === 'x64' && installationFolder &&
    path.dirname(app.getPath('exe')).toLowerCase() === installationFolder.toLowerCase()
  const appUpdater = new AppUpdater(eventPipe, app.getVersion(), statonUpdatesRepository, fetch,
    installedViaMsi ? {
      directory: path.join(app.getPath('userData'), 'update-packages'),
      async confirm (version) {
        const options: MessageBoxOptions = {
          type: 'question',
          title: 'Mise à jour de Staton',
          message: 'Installer Staton ' + version + ' ?',
          detail: 'Staton se fermera pendant l’installation et se rouvrira après une mise à jour réussie.',
          buttons: ['Installer', 'Plus tard'],
          defaultId: 1,
          cancelId: 1
        }
        const focused = BrowserWindow.getFocusedWindow()
        const choice = focused ? await dialog.showMessageBox(focused, options) : await dialog.showMessageBox(options)
        return choice.response === 0
      },
      async launch (file) {
        await openWindowsInstaller(file)
        app.quit()
      }
    } : undefined)
  tray = new AppTray(eventPipe, appUpdater)
  const logger = new Logger(eventPipe)
  const gameLogWatcher = new GameLogWatcher(eventPipe, logger)
  const gameConfig = new GameConfig(eventPipe, logger)
  const cloud = process.platform === 'win32' && !process.argv.includes('--local-game')
    ? new CloudDesktop(message => logger.write(`warn [Boosteroid] ${message}`))
    : undefined
  const poeWindow = new GameWindow(cloud)
  eventPipe.onEventAnyClient('CLIENT->MAIN::user-action', ({ action }) => {
    if (action === 'check-for-update') void appUpdater.check()
    if (action === 'install-update') void appUpdater.install()
  })
  const _httpProxy = new HttpProxy(server, logger)
  let bindUnavailable = false
  if (cloud) {
    bindUnavailable = !globalShortcut.register(shortcutToElectron(BOOSTEROID_BIND_KEY), () => cloud.bindCurrent())
    if (bindUnavailable) {
      logger.write(`warn [Boosteroid] ${BOOSTEROID_BIND_KEY} is already in use.`)
    }
    cloud.start()
  }
  app.on('will-quit', () => globalShortcut.unregisterAll())

  setTimeout(
    async () => {
      const overlay = new OverlayWindow(eventPipe, logger, poeWindow)
      new OverlayVisibility(eventPipe, overlay, gameConfig)
      const shortcuts = await Shortcuts.create(logger, overlay, poeWindow, gameConfig, eventPipe, bindUnavailable)
      eventPipe.onEventAnyClient('CLIENT->MAIN::update-host-config', (cfg) => {
        ocrReportsEnabled = Boolean(reportOcrFailure) && cfg.sendOcrReports === true
        cloud?.setReportImagesEnabled(ocrReportsEnabled && cfg.sendOcrReportImages === true)
        overlay.updateOpts(cfg.overlayKey, cfg.windowTitle)
        shortcuts.updateActions(cfg.shortcuts, cfg.stashScroll, cfg.logKeys, cfg.restoreClipboard, cfg.language)
        gameLogWatcher.restart(cfg.clientLog ?? '')
        gameConfig.readConfig(cfg.gameConfig ?? '')
        tray.overlayKey = cfg.overlayKey
      })
      uIOhook.start()
      const port = await startServer(appUpdater, logger, Boolean(cloud), Boolean(reportOcrFailure))
      appUpdater.checkAtStartup()
      // TODO: move up (currently crashes)
      logger.write(`info ${os.type()} ${os.release} / v${app.getVersion()}`)
      overlay.loadAppPage(port)
      tray.serverPort = port
    },
    // fixes(linux): window is black instead of transparent
    process.platform === 'linux' ? 1000 : 0
  )
})
