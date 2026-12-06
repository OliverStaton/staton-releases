import path from 'path'
import { app, Tray, Menu, shell, nativeImage, dialog } from 'electron'
import type { ServerEvents } from './server'
import type { AppUpdater } from './AppUpdater'

export class AppTray {
  public overlayKey = 'Shift + Space'
  private tray: Tray
  serverPort = 0

  constructor (server: ServerEvents, private updater: AppUpdater) {
    let trayImage = nativeImage.createFromPath(
      path.join(
        __dirname,
        process.env.STATIC!,
        process.platform === "win32" ? "icon.ico" : "icon.png"
      )
    )

    if (process.platform === 'darwin') {
      // Mac image size needs to be smaller, or else it looks huge. Size
      // guideline is from https://iconhandbook.co.uk/reference/chart/osx/
      trayImage = trayImage.resize({ width: 22, height: 22 })
    }

    this.tray = new Tray(trayImage)
    this.tray.setToolTip(`Staton poe trade v${app.getVersion()}`)
    this.rebuildMenu()

    server.onEventAnyClient('CLIENT->MAIN::user-action', ({ action }) => {
      if (action === 'quit') {
        app.quit()
      }
    })
  }

  rebuildMenu () {
    const contextMenu = Menu.buildFromTemplate([
      {
        label: 'Settings/League',
        click: () => {
          dialog.showMessageBox({
            title: 'Settings',
            message: `Ouvre Path of Exile dans Boosteroid et appuie sur "${this.overlayKey}". Clique sur l’engrenage pour les réglages. Si la fenêtre n’est pas détectée, appuie sur Ctrl+Alt+F8 dans Boosteroid.`
          })
        }
      },
      {
        label: 'Open in Browser',
        click: () => {
          shell.openExternal(`http://localhost:${this.serverPort}`)
        }
      },
      {
        label: 'Vérifier les mises à jour',
        visible: this.updater.enabled,
        click: async () => {
          const info = await this.updater.check()
          if (info.state === 'update-available') {
            if (info.canInstall) await this.updater.install()
            else await shell.openExternal(info.releaseUrl)
          } else {
            await dialog.showMessageBox({
              title: 'Mises à jour de Staton',
              message: info.state === 'error'
                ? 'La vérification a échoué. Réessaie dans quelques instants.'
                : 'Tu as la dernière version disponible de Staton.'
            })
          }
        }
      },
      { type: 'separator' },
      {
        label: 'Open config folder',
        click: () => {
          shell.openPath(path.join(app.getPath('userData'), 'staton-data'))
        }
      },
      {
        label: 'Quit',
        click: () => {
          app.quit()
        }
      }
    ])

    this.tray.setContextMenu(contextMenu)
  }
}
