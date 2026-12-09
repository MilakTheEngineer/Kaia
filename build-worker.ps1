param([Parameter(Mandatory)][string]$ConfigPath, [switch]$Once)
$ErrorActionPreference = 'Stop'
$config = Get-Content -LiteralPath $ConfigPath -Raw -Encoding UTF8 | ConvertFrom-Json
$node = (Get-Command $config.node -CommandType Application -ErrorAction Stop).Source
$workerArgs = @((Join-Path $PSScriptRoot 'build-worker.js'), (Resolve-Path -LiteralPath $ConfigPath).Path)
if ($Once) { $workerArgs += '--once' }
& $node @workerArgs
exit $LASTEXITCODE
