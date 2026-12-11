# Points OpenCode at a packed opencode-bastion tarball for a manual Desktop check.
# Backs up opencode.jsonc first; undo with scripts/desktop-dev-restore.ps1.
# Restart OpenCode Desktop afterwards: plugins load only at startup.
#
#   pwsh scripts/desktop-dev-install.ps1 -Tarball <path>\opencode-bastion-0.2.0.tgz
param(
  [Parameter(Mandatory)][string]$Tarball,
  [string]$ConfigDir = $(if ($env:XDG_CONFIG_HOME) { Join-Path $env:XDG_CONFIG_HOME "opencode" } else { Join-Path $HOME ".config\opencode" })
)
$ErrorActionPreference = "Stop"

$config = Join-Path $ConfigDir "opencode.jsonc"
$backupDir = Join-Path $ConfigDir ".bastion-dev-backup"
$devRoot = Join-Path $env:LOCALAPPDATA "opencode-bastion-dev"
$package = Join-Path $devRoot "package"

if (-not (Test-Path $config)) { throw "No config at $config" }
if (Test-Path $backupDir) { throw "A backup already exists at $backupDir. Run desktop-dev-restore.ps1 first." }
$tgz = (Resolve-Path $Tarball).Path

# Only an active (uncommented) "opencode-bastion" or "opencode-bastion@<version>" entry is replaced.
$text = [IO.File]::ReadAllText($config)
$entry = '(?m)^(\s*)"opencode-bastion(@[^"]*)?"'
if (-not [regex]::IsMatch($text, $entry)) { throw "No active `"opencode-bastion`" plugin entry in $config" }

New-Item -ItemType Directory -Path $backupDir | Out-Null
Copy-Item $config (Join-Path $backupDir "opencode.jsonc")

if (Test-Path $package) { Remove-Item -Recurse -Force $package }
New-Item -ItemType Directory -Path $devRoot -Force | Out-Null
tar -xzf $tgz -C $devRoot
if ($LASTEXITCODE -ne 0) { throw "tar failed with exit code $LASTEXITCODE" }

$jsonPath = $package.Replace("\", "\\")
$updated = [regex]::Replace($text, $entry, { param($m) "$($m.Groups[1].Value)`"$jsonPath`"" }, 1)
[IO.File]::WriteAllText($config, $updated)

Write-Host "Backed up $config to $backupDir"
Write-Host "opencode-bastion now loads from $package"
Write-Host "Restart OpenCode Desktop to load it. Undo: pwsh scripts/desktop-dev-restore.ps1"
