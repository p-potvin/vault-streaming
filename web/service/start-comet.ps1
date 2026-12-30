# The "Comet" runnable: the stream resolver and StremThru, in the small `vw-comet` WSL system (comet/run.py).
# The current run.py is copied into that system at each start.
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$distro = 'vw-comet'
if (@(wsl.exe -l -q) -notcontains $distro) { Write-Output "WSL has no '$distro' system: see docs/COMET-AT-HOME.md"; exit 1 }
wsl.exe --terminate $distro | Out-Null      # what an earlier start may have left running
Get-Content -Raw -Encoding utf8 (Join-Path $PSScriptRoot 'comet\run.py') | wsl.exe -d $distro -u root -- sh -c 'tr -d "\r" > /opt/vw/run.py'
try { wsl.exe -d $distro -u root -- /usr/local/bin/python3 /opt/vw/run.py; $code = $LASTEXITCODE }
finally { wsl.exe --terminate $distro | Out-Null }
exit $code
