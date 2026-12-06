param(
    [Parameter(Mandatory)][string]$Destination,
    [ValidatePattern('^[a-zA-Z0-9-]{1,39}/[a-zA-Z0-9][a-zA-Z0-9_.-]{0,99}$')]
    [string]$UpdatesRepository,
    [ValidatePattern('^https://[0-9a-fA-F]{32}@o[0-9]+\.ingest(\.[a-z]{2,8})?\.sentry\.io/[0-9]+/?$')]
    [string]$OcrReportsDsn
)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$main = Join-Path $root 'main'
$runtime = Join-Path $main 'node_modules\electron\dist'
$renderer = Join-Path $root 'renderer\dist'
$destinationFolder = [System.IO.Path]::GetFullPath($Destination)
if (Test-Path -LiteralPath $destinationFolder) {
    throw 'Choose a new directory for the portable build.'
}

$resources = Join-Path $destinationFolder 'resources'
$app = Join-Path $resources 'app'
$modules = Join-Path $app 'node_modules'
New-Item -ItemType Directory -Path $modules -Force | Out-Null
Get-ChildItem -LiteralPath $runtime | Where-Object { $_.Name -notin @('electron.exe', 'resources') } |
    Copy-Item -Destination $destinationFolder -Recurse
$launcher = Join-Path $destinationFolder 'Staton poe trade.exe'
Copy-Item -LiteralPath (Join-Path $runtime 'electron.exe') -Destination $launcher
$resourceEditor = Join-Path $main 'node_modules\electron-winstaller\vendor\rcedit.exe'
$icon = Join-Path $renderer 'icon.ico'
& $resourceEditor $launcher --set-icon $icon --set-version-string ProductName 'Staton poe trade' --set-version-string FileDescription 'Staton poe trade' --set-version-string OriginalFilename 'Staton poe trade.exe' --set-version-string InternalName 'Staton poe trade'
if ($LASTEXITCODE -ne 0) { throw 'Could not update the Windows executable resources.' }
Get-ChildItem -LiteralPath $renderer | Copy-Item -Destination $app -Recurse
Copy-Item -LiteralPath (Join-Path $main 'dist\main.js'),(Join-Path $main 'dist\vision.js') -Destination $app
Copy-Item -LiteralPath (Join-Path $root 'cloud-native\boosteroid-ocr.exe') -Destination $resources
foreach ($module in @('electron-overlay-window', 'uiohook-napi', 'node-gyp-build', 'throttle-debounce')) {
    Copy-Item -LiteralPath (Join-Path $main "node_modules\$module") -Destination $modules -Recurse
}

$metadata = Get-Content -LiteralPath (Join-Path $main 'package.json') -Raw | ConvertFrom-Json
$appMetadata = @{
    name = $metadata.name
    productName = 'Staton poe trade'
    version = $metadata.version
    main = 'main.js'
    license = 'MIT'
}
if ($UpdatesRepository) {
    $appMetadata.statonUpdatesRepository = $UpdatesRepository
}
if (!$OcrReportsDsn) {
    $OcrReportsDsn = $metadata.statonOcrReportsDsn
}
if ($OcrReportsDsn) {
    $appMetadata.statonOcrReportsDsn = $OcrReportsDsn
}
$appMetadata | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $app 'package.json') -Encoding utf8
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $destinationFolder 'LICENSE-CODE.txt')
node (Join-Path $root 'collect-licenses.cjs') $destinationFolder
if ($LASTEXITCODE -ne 0) { throw 'Could not collect dependency license notices.' }
Copy-Item -LiteralPath (Join-Path $root 'BOOSTEROID-LIRE-MOI.txt') -Destination (Join-Path $destinationFolder 'LIRE-MOI.txt')
