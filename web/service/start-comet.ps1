# The "Comet" runnable: the stream resolver and StremThru, in the small `vw-comet` WSL system (comet/run.py).
# The current run.py is copied into that system at each start.
$ErrorActionPreference = 'Stop'
$env:WSL_UTF8 = '1'
$distro = 'vw-comet'
if (@(wsl.exe -l -q) -notcontains $distro) { Write-Output "WSL has no '$distro' system: see docs/COMET-AT-HOME.md"; exit 1 }
wsl.exe --terminate $distro | Out-Null      # what an earlier start may have left running
# copied by Linux itself: Windows PowerShell 5.1 (the runner's) changes a text it pipes into another program
wsl.exe -d $distro -u root --cd $PSScriptRoot -- cp comet/run.py /opt/vw/run.py
if ($LASTEXITCODE) { Write-Output 'run.py could not be copied into the WSL system'; exit 1 }
try { wsl.exe -d $distro -u root -- /usr/local/bin/python3 /opt/vw/run.py; $code = $LASTEXITCODE }
finally { wsl.exe --terminate $distro | Out-Null }
exit $code
