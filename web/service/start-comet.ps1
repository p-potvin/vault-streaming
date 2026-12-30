# The "Comet" runnable: the stream resolver and StremThru, natively on Windows (comet/run.py, docs/COMET-AT-HOME.md).
$ErrorActionPreference = 'Stop'
$home_ = if ($env:VW_COMET_HOME) { $env:VW_COMET_HOME } else { 'E:\VaultWares\comet\native' }
$python = Join-Path $home_ '.venv\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) { Write-Output "Comet is not installed in ${home_}: see docs/COMET-AT-HOME.md"; exit 1 }
$ErrorActionPreference = 'Continue'         # what the program writes on its error output is log, not a reason to stop
& $python (Join-Path $PSScriptRoot 'comet\run.py')
exit $LASTEXITCODE
