param(
    [Parameter(Mandatory)][string]$PortableDirectory,
    [Parameter(Mandatory)][string]$OutputPath,
    [Parameter(Mandatory)][string]$BuildDirectory
)
$ErrorActionPreference = 'Stop'

$portable = (Resolve-Path -LiteralPath $PortableDirectory).Path
$output = [IO.Path]::GetFullPath($OutputPath)
$build = [IO.Path]::GetFullPath($BuildDirectory)
$wix = Join-Path $PSScriptRoot 'main\node_modules\electron-winstaller\vendor'
foreach ($relative in 'Staton poe trade.exe', 'resources\boosteroid-ocr.exe', 'resources\app\package.json',
    'resources\app\icon.ico', 'LICENSE-CODE.txt', 'LICENSE', 'LICENSES.chromium.html', 'THIRD-PARTY-LICENSES') {
    if (-not (Test-Path -LiteralPath (Join-Path $portable $relative))) {
        throw "Missing portable package entry: $relative"
    }
}
$version = (Get-Content -LiteralPath (Join-Path $portable 'resources\app\package.json') -Raw |
    ConvertFrom-Json).version
New-Item -ItemType Directory -Path $build, ([IO.Path]::GetDirectoryName($output)) -Force | Out-Null
$source = Join-Path $build 'Staton.wxs'
$objectFile = Join-Path $build 'Staton.wixobj'
$ns = 'http://schemas.microsoft.com/wix/2006/wi'
$components = [Collections.Generic.List[string]]::new()
$sha = [Security.Cryptography.SHA256]::Create()

function Get-IdentityBytes([string]$key) {
    $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes('Staton.Poe.Trade.MSI/' + $key.ToLowerInvariant()))
}

function Get-Identity([string]$prefix, [string]$relative) {
    $hex = [BitConverter]::ToString((Get-IdentityBytes "$prefix/$relative")).Replace('-', '')
    $prefix + $hex.Substring(0, 32)
}

function Get-ComponentGuid([string]$key) {
    [Guid]::new([byte[]]((Get-IdentityBytes "guid/$key")[0..15])).ToString('D')
}

function Start-Tag([string]$name, [Collections.IDictionary]$attributes) {
    $writer.WriteStartElement($name, $ns)
    foreach ($entry in $attributes.GetEnumerator()) {
        $writer.WriteAttributeString([string]$entry.Key, [string]$entry.Value)
    }
}

function Write-Tag([string]$name, [Collections.IDictionary]$attributes, [string]$text) {
    Start-Tag $name $attributes
    if ($text) { $writer.WriteString($text) }
    $writer.WriteEndElement()
}

function Open-Component([string]$id, [string]$relative) {
    Start-Tag 'Component' @{ Id = $id; Guid = (Get-ComponentGuid $relative); Win64 = 'yes' }
    $components.Add($id)
}

function Close-Component([string]$id, [string]$folderId) {
    Write-Tag 'RemoveFolder' @{ Id = "R$id"; Directory = $folderId; On = 'uninstall' }
    Write-Tag 'RegistryValue' @{
        Root = 'HKCU'; Key = 'Software\Staton\Installer'; Name = $id
        Type = 'integer'; Value = '1'; KeyPath = 'yes'
    }
    $writer.WriteEndElement()
}

function Write-Payload([string]$fullPath, [string]$relative, [string]$folderId) {
    $entries = @(Get-ChildItem -LiteralPath $fullPath -Force | Sort-Object Name)
    $componentId = Get-Identity 'C' $relative
    Open-Component $componentId "payload/$relative"
    foreach ($file in $entries | Where-Object { -not $_.PSIsContainer }) {
        if ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Unexpected link in payload: $($file.FullName)"
        }
        $fileId = if ($relative -eq '.' -and $file.Name -eq 'Staton poe trade.exe') {
            'StatonExe'
        } else {
            Get-Identity 'F' "$relative/$($file.Name)"
        }
        Write-Tag 'File' @{ Id = $fileId; Source = $file.FullName; Name = $file.Name }
    }
    if ($relative -eq '.') {
        Write-Tag 'Shortcut' @{
            Id = 'StatonStart'; Directory = 'STATONMENUDIR'; Name = 'Staton poe trade'
            Description = 'Estimation des objets pour Path of Exile sur Boosteroid'
            Target = '[#StatonExe]'; WorkingDirectory = 'INSTALLFOLDER'; Icon = 'StatonIcon.ico'; Advertise = 'no'
        }
        Write-Tag 'RemoveFolder' @{ Id = 'RemoveStatonMenu'; Directory = 'STATONMENUDIR'; On = 'uninstall' }
    }
    Close-Component $componentId $folderId

    foreach ($directory in $entries | Where-Object PSIsContainer) {
        if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) {
            throw "Unexpected directory link in payload: $($directory.FullName)"
        }
        $part = "$relative/$($directory.Name)"
        $id = Get-Identity 'D' $part
        Start-Tag 'Directory' @{ Id = $id; Name = $directory.Name }
        Write-Payload $directory.FullName $part $id
        $writer.WriteEndElement()
    }
}

function Write-Dialog([string]$id, [string]$title, [string]$summary, [string]$button, [bool]$cancel) {
    $attributes = @{ Id = $id; Width = '370'; Height = '190'; Title = 'Staton poe trade' }
    Start-Tag 'Dialog' $attributes
    Write-Tag 'Control' @{ Id = 'Title'; Type = 'Text'; X = '19'; Y = '18'; Width = '332'; Height = '22'; Text = "{\StatonTitle}$title" }
    Write-Tag 'Control' @{ Id = 'Summary'; Type = 'Text'; X = '19'; Y = '52'; Width = '332'; Height = '86'; Text = $summary }
    Start-Tag 'Control' @{
        Id = 'Continue'; Type = 'PushButton'; X = '213'; Y = '153'; Width = '65'; Height = '19'
        Text = $button; Default = 'yes'; Cancel = $(if ($cancel) { 'no' } else { 'yes' })
    }
    Write-Tag 'Publish' @{ Event = 'EndDialog'; Value = 'Return' } '1'
    $writer.WriteEndElement()
    if ($cancel) {
        Start-Tag 'Control' @{
            Id = 'Cancel'; Type = 'PushButton'; X = '286'; Y = '153'; Width = '65'; Height = '19'
            Text = 'Annuler'; Cancel = 'yes'
        }
        Write-Tag 'Publish' @{ Event = 'EndDialog'; Value = 'Exit' } '1'
        $writer.WriteEndElement()
    }
    $writer.WriteEndElement()
}

$options = [Xml.XmlWriterSettings]::new()
$options.Indent = $true
$options.Encoding = [Text.UTF8Encoding]::new($false)
$writer = [Xml.XmlWriter]::Create($source, $options)
try {
    $writer.WriteStartDocument()
    Start-Tag 'Wix' @{}
    Start-Tag 'Product' @{
        Id = (Get-ComponentGuid "product/$version"); UpgradeCode = 'cc793aff-1de0-427a-a9ba-4746202307f0'
        Name = 'Staton poe trade'; Language = '1036'; Codepage = '1252'; Version = $version; Manufacturer = 'Staton'
    }
    Write-Tag 'Package' @{
        InstallerVersion = '500'; InstallScope = 'perUser'; Compressed = 'yes'
        Description = 'Installation de Staton poe trade pour Windows'
    }
    Write-Tag 'MediaTemplate' @{ EmbedCab = 'yes'; CompressionLevel = 'mszip' }
    Write-Tag 'MajorUpgrade' @{ Schedule = 'afterInstallInitialize'; DowngradeErrorMessage = 'Une version plus récente de Staton est déjà installée.' }
    Write-Tag 'Icon' @{ Id = 'StatonIcon.ico'; SourceFile = (Join-Path $portable 'resources\app\icon.ico') }
    Write-Tag 'Property' @{ Id = 'ARPPRODUCTICON'; Value = 'StatonIcon.ico' }
    Write-Tag 'Property' @{ Id = 'ARPNOMODIFY'; Value = '1' }
    Write-Tag 'SetProperty' @{ Id = 'ARPINSTALLLOCATION'; Value = '[INSTALLFOLDER]'; After = 'CostFinalize'; Sequence = 'execute' }
    Write-Tag 'CustomAction' @{
        Id = 'RestartStatonAfterUpgrade'; FileKey = 'StatonExe'; ExeCommand = ''
        Execute = 'immediate'; Return = 'asyncNoWait'
    }

    Start-Tag 'Directory' @{ Id = 'TARGETDIR'; Name = 'SourceDir' }
    Start-Tag 'Directory' @{ Id = 'LocalAppDataFolder' }
    Start-Tag 'Directory' @{ Id = 'INSTALLFOLDER'; Name = 'Staton poe trade' }
    Write-Payload $portable '.' 'INSTALLFOLDER'
    $writer.WriteEndElement()
    $writer.WriteEndElement()
    Start-Tag 'Directory' @{ Id = 'ProgramMenuFolder' }
    Start-Tag 'Directory' @{ Id = 'STATONMENUDIR'; Name = 'Staton poe trade' }
    $writer.WriteEndElement()
    $writer.WriteEndElement()
    $writer.WriteEndElement()

    Start-Tag 'Feature' @{ Id = 'Staton'; Title = 'Staton poe trade'; Level = '1' }
    foreach ($component in $components) { Write-Tag 'ComponentRef' @{ Id = $component } }
    $writer.WriteEndElement()

    Start-Tag 'InstallExecuteSequence' @{}
    Write-Tag 'Custom' @{ Action = 'RestartStatonAfterUpgrade'; After = 'InstallFinalize' } 'WIX_UPGRADE_DETECTED AND NOT Installed'
    $writer.WriteEndElement()

    Start-Tag 'UI' @{ Id = 'StatonUI' }
    Write-Tag 'TextStyle' @{ Id = 'StatonText'; FaceName = 'Segoe UI'; Size = '9' }
    Write-Tag 'TextStyle' @{ Id = 'StatonTitle'; FaceName = 'Segoe UI'; Size = '15'; Bold = 'yes' }
    Write-Tag 'Property' @{ Id = 'DefaultUIFont'; Value = 'StatonText' }
    Write-Dialog 'StartStaton' 'Installer Staton poe trade' "Staton sera installé pour ce compte Windows." 'Installer' $true
    Start-Tag 'Dialog' @{ Id = 'ProgressStaton'; Width = '370'; Height = '190'; Title = 'Staton poe trade'; Modeless = 'yes' }
    Write-Tag 'Control' @{ Id = 'Title'; Type = 'Text'; X = '19'; Y = '18'; Width = '332'; Height = '22'; Text = '{\StatonTitle}Installation en cours'; TabSkip = 'no' }
    Write-Tag 'Control' @{ Id = 'Summary'; Type = 'Text'; X = '19'; Y = '52'; Width = '332'; Height = '18'; Text = 'Copie des fichiers de Staton poe trade…' }
    Start-Tag 'Control' @{
        Id = 'Progress'; Type = 'ProgressBar'; X = '19'; Y = '78'; Width = '332'; Height = '12'
        ProgressBlocks = 'yes'; Text = 'Progression'
    }
    Write-Tag 'Subscribe' @{ Event = 'SetProgress'; Attribute = 'Progress' }
    $writer.WriteEndElement()
    $writer.WriteEndElement()
    Write-Dialog 'FailedStaton' 'Installation interrompue' "L’installation a échoué. Si Staton est ouvert, ferme-le avant de réessayer." 'Fermer' $false
    Write-Dialog 'FinishStaton' 'Installation terminée' "Ouvre Staton poe trade depuis le menu Démarrer." 'Terminer' $false
    $writer.WriteEndElement()
    Start-Tag 'InstallUISequence' @{}
    Write-Tag 'Show' @{ Dialog = 'StartStaton'; After = 'CostFinalize' } 'NOT Installed'
    Write-Tag 'Show' @{ Dialog = 'ProgressStaton'; Before = 'ExecuteAction' } 'NOT Installed'
    Write-Tag 'Show' @{ Dialog = 'FinishStaton'; OnExit = 'success' } 'NOT Installed'
    Write-Tag 'Show' @{ Dialog = 'FailedStaton'; OnExit = 'error' } '1'
    $writer.WriteEndElement()

    $writer.WriteEndElement()
    $writer.WriteEndElement()
    $writer.WriteEndDocument()
} finally {
    $writer.Dispose()
    $sha.Dispose()
}

& (Join-Path $wix 'candle.exe') -nologo -arch x64 -out $objectFile $source
if ($LASTEXITCODE -ne 0) { throw 'WiX could not compile the installer.' }
# The compact per-user wizard omits standard maintenance and admin dialogs.
& (Join-Path $wix 'light.exe') -nologo -spdb -sice:ICE20 -out $output $objectFile
if ($LASTEXITCODE -ne 0) { throw 'WiX could not link the installer.' }
