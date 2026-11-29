# Runs scripts/ingest-front-page.js once, appends its output to the log, and exits with its exit code. Run by the
# "Vault Streaming Front Page" runnable (vault-runnables; it was the scheduled task "\VaultWares\Vault Streaming
# Front Page", scripts/Register-FrontPageTask.ps1).
#
# node's warnings go to stderr. Under $ErrorActionPreference = "Stop", Windows PowerShell turns the first stderr
# line of `& node ... 2>&1` into a terminating NativeCommandError: a "[raggae] ..." warning ended the run with exit 1
# in the middle of a list (Sun 29 Nov 2026). The node call runs with "Continue" and the run reports node's own code.
$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$logDir = Join-Path $env:LOCALAPPDATA "VaultWares\vault-streaming"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$log = Join-Path $logDir "front-page-ingest.log"
$stamp = Get-Date -Format "ddd, dd MMM yyyy HH:mm"
Add-Content -Path $log -Value "---- $stamp"
Push-Location $repo
$code = 1
try {
    $ErrorActionPreference = "Continue"
    & node "scripts\ingest-front-page.js" 2>&1 | ForEach-Object {
        $line = "$_"
        Write-Output $line                # the runnable's live log
        Add-Content -Path $log -Value $line
    }
    $code = $LASTEXITCODE
    Add-Content -Path $log -Value "exit $code"
} finally {
    $ErrorActionPreference = "Stop"
    Pop-Location
}
exit $code
