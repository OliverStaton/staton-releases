$ErrorActionPreference = 'Stop'
$winmd = Join-Path $env:windir 'System32\WinMetadata'
$framework = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319'
$gac = Join-Path $env:windir 'Microsoft.NET\assembly\GAC_MSIL\System.Runtime.WindowsRuntime'
$runtime = (Get-ChildItem -LiteralPath $gac -Recurse -Filter '*.dll' | Select-Object -First 1).FullName
$references = @('Windows.Foundation', 'Windows.Globalization', 'Windows.Storage', 'Windows.Graphics', 'Windows.Media') |
    ForEach-Object { '/r:' + (Join-Path $winmd ($_ + '.winmd')) }

Push-Location -LiteralPath $PSScriptRoot
try {
    & (Join-Path $framework 'csc.exe') /nologo /target:exe /platform:x64 /optimize+ /out:boosteroid-ocr.exe /r:System.Runtime.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll "/r:$runtime" @references CloudBridge.cs ScreenTooltip.cs WindowsOcr.cs GameInput.cs SocketLinks.cs
    if ($LASTEXITCODE -ne 0) { throw 'Windows OCR helper compilation failed.' }
} finally {
    Pop-Location
}
