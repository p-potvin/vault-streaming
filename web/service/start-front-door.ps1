# The "Home Front Door" runnable: https for this PC's own names, and Comet's door for the TV (front-door.js).
$ErrorActionPreference = 'Stop'
$node = (Get-Command node -ErrorAction Stop).Source
& $node (Join-Path $PSScriptRoot 'front-door.js')
exit $LASTEXITCODE
