param(
    [string]$HostAddress = "127.0.0.1",
    [int]$Port = 8787,
    [string]$Distro = "Ubuntu",
    [string]$VenvPath = "/home/hamad/.bait-ocr-venv"
)

$ErrorActionPreference = "Stop"

# Convert Windows script directory to WSL path safely
$ScriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$ScriptDirPosix = $ScriptDir -replace '\\', '/'
$WslDir = ((& wsl -d $Distro -- wslpath -a $ScriptDirPosix) | Out-String).Trim()
if (-not $WslDir) {
    throw "Failed to resolve WSL path for $ScriptDir"
}

# Forward OCR environment variables securely via WSLENV (no secrets on command line)
$env:OCR_HOST = $HostAddress
$env:OCR_PORT = [string]$Port
$ForwardVars = @("OCR_HOST", "OCR_PORT")
foreach ($Name in @("OCR_SIDECAR_TOKEN", "OCR_MAX_CONCURRENT", "OCR_DEADLINE_S", "OCR_ALLOW_REMOTE_HOST", "OCR_THREADS", "OCR_KENLM_AR_PATH", "OCR_KENLM_EN_PATH")) {
    if (-not [string]::IsNullOrEmpty((Get-Item "Env:$Name" -ErrorAction SilentlyContinue).Value)) {
        $ForwardVars += $Name
    }
}
$env:WSLENV = ($ForwardVars | Select-Object -Unique) -join ":"

Write-Host "[start-sidecar] Launching OCR sidecar in WSL ($Distro) at http://${HostAddress}:${Port} ..."
& wsl -d $Distro --cd $WslDir -- "$VenvPath/bin/python" "$WslDir/server.py"
