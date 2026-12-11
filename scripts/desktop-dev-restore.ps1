# Restores the opencode.jsonc saved by scripts/desktop-dev-install.ps1 and removes
# the extracted dev package. Restart OpenCode Desktop afterwards.
#
#   pwsh scripts/desktop-dev-restore.ps1
param(
  [string]$ConfigDir = $(if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME "opencode" } else { Join-Path $HOME ".config\opencode" })
)
$ErrorActionPreference = "Stop"

$config = Join-Path $ConfigDir "opencode.jsonc"
$backupDir = Join-Path $ConfigDir ".bastion-dev-backup"
$backup = Join-Path $backupDir "opencode.jsonc"
$devRoot = Join-Path $env:LOCALAPPDATA "opencode-bastion-dev"

if (-not (Test-Path $backup)) { throw "No backup at $backup" }
Copy-Item $backup $config -Force
Remove-Item -Recurse -Force $backupDir
if (Test-Path $devRoot) { Remove-Item -Recurse -Force $devRoot }

Write-Host "Restored $config. Restart OpenCode Desktop."
