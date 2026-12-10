param([string]$OutputDirectory = (Join-Path $PSScriptRoot 'dist'))

$ErrorActionPreference = 'Stop'
$electronVersion = '45.6.2'
$asset = "electron-v$electronVersion-win32-x64.zip"
$origin = "https://github.com/electron/electron/releases/download/v$electronVersion"
$tempRoot = (Resolve-Path -LiteralPath ([IO.Path]::GetTempPath())).Path
$cache = Join-Path $tempRoot "kaia-electron-$electronVersion"
$null = New-Item -ItemType Directory -Path $cache -Force
$runtime = Join-Path $cache $asset
$checksums = Join-Path $cache 'SHASUMS256.txt'
if (-not (Test-Path -LiteralPath $checksums -PathType Leaf)) {
    Invoke-WebRequest -UseBasicParsing -Uri "$origin/SHASUMS256.txt" -OutFile $checksums
}
$pattern = '(?i)^[a-f0-9]{64}\s+\*?' + [regex]::Escape($asset) + '$'
$checksum = Select-String -LiteralPath $checksums -Pattern $pattern | Select-Object -First 1
if (-not $checksum) { throw 'The Electron release does not list the Windows x64 checksum.' }
$expected = $checksum.Line.Substring(0, 64)
if (-not (Test-Path -LiteralPath $runtime -PathType Leaf) -or
    (Get-FileHash -LiteralPath $runtime -Algorithm SHA256).Hash -ine $expected) {
    Invoke-WebRequest -UseBasicParsing -Uri "$origin/$asset" -OutFile $runtime
}
if ((Get-FileHash -LiteralPath $runtime -Algorithm SHA256).Hash -ine $expected) {
    throw 'The Electron runtime checksum does not match.'
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw | ConvertFrom-Json).version
$name = "Kaia-Desktop-$version-win-x64.zip"
$null = New-Item -ItemType Directory -Path $OutputDirectory -Force
$destination = Join-Path (Resolve-Path -LiteralPath $OutputDirectory).Path $name
$staging = Join-Path $tempRoot ("kaia-package-" + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $staging
try {
    $bundle = Join-Path $staging 'Kaia Desktop'
    [IO.Compression.ZipFile]::ExtractToDirectory($runtime, $bundle)
    Rename-Item -LiteralPath (Join-Path $bundle 'electron.exe') -NewName 'Kaia Desktop.exe'
    $app = Join-Path $bundle 'resources\app'
    $desktop = Join-Path $app 'desktop'
    $public = Join-Path $app 'public'
    $null = New-Item -ItemType Directory -Path $desktop, $public
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Destination $app
    foreach ($file in 'main.js', 'preload.cjs', 'kaia-client.js', 'project.js', 'workspace-core.js', 'workspace-ui.js', 'workspace.html', 'workspace.css') {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot $file) -Destination $desktop
    }
    $web = Join-Path (Split-Path -Parent $PSScriptRoot) 'public'
    foreach ($file in 'index.html', 'app.js', 'app.css') {
        Copy-Item -LiteralPath (Join-Path $web $file) -Destination $public
    }
    $archive = Join-Path $staging $name
    [IO.Compression.ZipFile]::CreateFromDirectory($bundle, $archive, [IO.Compression.CompressionLevel]::Fastest, $true)
    Move-Item -LiteralPath $archive -Destination $destination -Force
    Write-Output $destination
} finally {
    $resolved = (Resolve-Path -LiteralPath $staging).Path
    $prefix = (Join-Path $tempRoot 'kaia-package-')
    if ($resolved -eq $staging -and $resolved.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) {
        Remove-Item -LiteralPath $resolved -Recurse -Force
    }
}
