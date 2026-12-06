const fs = require('node:fs')
const path = require('node:path')

const destination = path.resolve(process.argv[2], 'THIRD-PARTY-LICENSES')
const seen = new Set()

function findPackage (name, from) {
  for (let directory = from; ; directory = path.dirname(directory)) {
    const candidate = path.join(directory, 'node_modules', name)
    if (fs.existsSync(path.join(candidate, 'package.json'))) return candidate
    if (path.dirname(directory) === directory) return
  }
}

function collect (name, from) {
  const directory = findPackage(name, from)
  if (!directory || seen.has(directory)) return
  seen.add(directory)

  const manifest = JSON.parse(fs.readFileSync(path.join(directory, 'package.json')))
  const noticeFiles = fs.readdirSync(directory, { withFileTypes: true })
    .filter(file => file.isFile() && /^(licen[sc]e|copying|copyright|notice|thirdpartynotice)([-.]|$)/i.test(file.name))
  const target = path.join(destination, name.replace('/', '+') + '@' + manifest.version)
  fs.mkdirSync(target, { recursive: true })
  for (const file of noticeFiles) {
    fs.copyFileSync(path.join(directory, file.name), path.join(target, file.name))
  }
  const license = manifest.license ?? 'See the upstream package'
  fs.writeFileSync(path.join(target, 'PACKAGE.txt'), `${name} ${manifest.version}\n${license}\n`)

  for (const dependency of Object.keys(manifest.dependencies ?? {})) collect(dependency, directory)
}

const renderer = path.join(__dirname, 'renderer')
const main = path.join(__dirname, 'main')
const rendererDependencies = require('./renderer/package.json').dependencies
for (const name of Object.keys(rendererDependencies)) collect(name, renderer)

for (const name of [
  'electron-overlay-window', 'uiohook-napi', 'node-gyp-build', 'throttle-debounce',
  'electron-updater', 'ini', 'ws', 'comlink', '@wokwi/bmp-ts'
]) collect(name, main)
