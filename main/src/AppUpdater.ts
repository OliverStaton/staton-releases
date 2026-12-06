import type { ServerEvents } from './server'
import type { UpdateInfo } from '../../ipc/types'
import { readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { downloadUpdate, type UpdateAsset } from './UpdateInstaller'

const releaseTag = /^v?(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/
const repositoryPath = /^[a-z0-9-]{1,39}\/[a-z0-9][a-z0-9_.-]{0,99}$/i
const msiName = /^Staton-poe-trade-(\d+\.\d+\.\d+)-Setup-x64\.msi$/
const partialSuffix = /\.[a-f0-9-]{36}\.part$/i

interface InstallActions {
  directory: string
  confirm: (version: string) => Promise<boolean>
  launch: (file: string) => Promise<void>
}

function isNewer (installed: string, tag: RegExpMatchArray) {
  const current = installed.match(releaseTag)
  if (!current) return false
  for (let index = 1; index <= 3; index++) {
    const difference = Number(tag[index]) - Number(current[index])
    if (difference !== 0) return difference > 0
  }
  return false
}

export class AppUpdater {
  info: UpdateInfo = { state: 'initial' }
  private readonly repository: string | undefined
  private started = false
  private pending: Promise<UpdateInfo> | undefined
  private installPending: Promise<void> | undefined
  private asset: UpdateAsset | undefined

  constructor (
    private server: ServerEvents,
    private version: string,
    repository: unknown,
    private fetchRelease = globalThis.fetch,
    private installActions?: InstallActions
  ) {
    if (typeof repository === 'string' && repositoryPath.test(repository) && !process.argv.includes('--no-updates')) {
      this.repository = repository
    }
  }

  get enabled () { return this.repository !== undefined }

  checkAtStartup () {
    if (!this.enabled || this.started) return
    this.started = true
    if (this.installActions) void this.removeInstalledPackages(this.installActions.directory)
    void this.check()
    setInterval(() => void this.check(), 16 * 60 * 60 * 1000).unref()
  }

  check (): Promise<UpdateInfo> {
    if (!this.repository || this.installPending) return Promise.resolve(this.info)
    this.pending ??= this.findRelease(this.repository).finally(() => { this.pending = undefined })
    return this.pending
  }

  install (): Promise<void> {
    if (this.installPending) return this.installPending
    if (this.info.state !== 'update-available' || !this.asset || !this.installActions) return Promise.resolve()
    this.installPending = this.installRelease(this.info, this.asset, this.installActions)
      .finally(() => { this.installPending = undefined })
    return this.installPending
  }

  private async installRelease (
    info: Extract<UpdateInfo, { state: 'update-available' }>, asset: UpdateAsset, actions: InstallActions
  ) {
    try {
      if (!await actions.confirm(info.version)) return
      this.report({ ...info, installStatus: 'downloading' })
      const file = await downloadUpdate(asset, actions.directory, this.fetchRelease)
      await actions.launch(file)
    } catch {
      this.report({ ...info, installStatus: 'error' })
    }
  }

  private async removeInstalledPackages (directory: string) {
    try {
      for (const name of await readdir(directory)) {
        const version = msiName.exec(name.replace(partialSuffix, ''))?.[1]?.match(releaseTag)
        if (version && (partialSuffix.test(name) || !isNewer(this.version, version))) {
          await rm(path.join(directory, name), { force: true }).catch(() => {})
        }
      }
    } catch {
      // No staged updates, or Windows Installer still has the directory in use.
    }
  }

  private report (info: UpdateInfo): UpdateInfo {
    this.info = info
    this.server.sendEventTo('broadcast', { name: 'MAIN->CLIENT::updater-state', payload: info })
    return info
  }

  private async findRelease (repository: string): Promise<UpdateInfo> {
    this.asset = undefined
    this.report({ state: 'checking-for-update' })
    const current = () => this.report({ state: 'update-not-available', checkedAt: Date.now() })
    try {
      const response = await this.fetchRelease(`https://api.github.com/repos/${repository}/releases/latest`, {
        headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'Staton-poe-trade' },
        redirect: 'error',
        signal: AbortSignal.timeout(8000)
      })
      if (response.status === 404) return current()
      if (!response.ok) throw new Error('Update check failed')
      const release = await response.json() as {
        tag_name?: string
        draft?: boolean
        prerelease?: boolean
        assets?: Array<{ name?: string, state?: string, size?: number, digest?: string }>
      }
      if (release.draft || release.prerelease) return current()
      const tag = typeof release.tag_name === 'string' ? release.tag_name.match(releaseTag) : null
      if (!tag || !isNewer(this.version, tag)) return current()

      const version = tag.slice(1).join('.')
      const file = `Staton-poe-trade-${version}-Setup-x64.msi`
      const asset = Array.isArray(release.assets) ? release.assets.find(candidate =>
        candidate?.name === file && candidate.state === 'uploaded' &&
          typeof candidate.size === 'number' && candidate.size > 0) : undefined
      if (!asset) return current()
      const digest = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest ?? '')?.[1]
      if (this.installActions && digest && asset.size !== undefined &&
          Number.isSafeInteger(asset.size) && asset.size < 2 * 1024 ** 3) {
        this.asset = {
          name: file, size: asset.size, digest: digest.toLowerCase(),
          url: `https://github.com/${repository}/releases/download/${tag[0]}/${file}`
        }
      }
      // Use the configured repository and the validated tag for the browser link.
      return this.report({
        state: 'update-available', version, canInstall: this.asset !== undefined,
        releaseUrl: `https://github.com/${repository}/releases/tag/${tag[0]}`
      })
    } catch {
      return this.report({ state: 'error', checkedAt: Date.now() })
    }
  }
}
