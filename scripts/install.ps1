<#
.SYNOPSIS
  Baseline Windows installer for AIVIS Studio (bundled with AIVIS Stage 1 + HyperFrames Visual Studio Editor).

.EXAMPLE
  irm https://github.com/msk-one/aivis-studio/releases/latest/download/install.ps1 | iex

.EXAMPLE
  .\install.ps1 -BundlePath .\aivis-studio-v0.2.0-bundle.zip -InstallDir "$env:LOCALAPPDATA\Programs\aivis-studio"
#>
param(
  [string]$Version = "latest",
  [string]$Repo = "msk-one/aivis-studio",
  [string]$InstallDir = (Join-Path $env:LOCALAPPDATA "Programs\aivis-studio"),
  [string]$BundlePath = "",
  [switch]$NoPathUpdate,
  [switch]$SkipStage1,
  [switch]$NonInteractive
)

$ErrorActionPreference = "Stop"

function Write-Info([string]$Msg) { Write-Host "[aivis-studio] $Msg" -ForegroundColor Cyan }
function Write-Ok([string]$Msg)   { Write-Host "[aivis-studio] $Msg" -ForegroundColor Green }
function Write-Warn([string]$Msg) { Write-Host "[aivis-studio] $Msg" -ForegroundColor Yellow }

# 1. Verify Node.js 22+ & check FFmpeg
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) {
  Write-Warn "Node.js 22+ is required. Install with: winget install OpenJS.NodeJS.LTS"
  throw "Node.js 22+ not found on PATH."
}
$nodeVerRaw = (& node -v).Trim()
$nodeMajor = [int]($nodeVerRaw.TrimStart("v").Split(".")[0])
if ($nodeMajor -lt 22) {
  throw "Node.js 22+ is required (detected $nodeVerRaw). Upgrade via: winget install OpenJS.NodeJS.LTS"
}
Write-Ok "Node.js $nodeVerRaw detected."

if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
  Write-Warn "FFmpeg not found on PATH. Install with: winget install Gyan.FFmpeg"
}

$tmpDir = Join-Path ([System.IO.Path]::GetTempPath()) ("aivis-studio-install-" + [Guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $tmpDir -Force | Out-Null

try {
  $archivePath = ""
  if ($BundlePath) {
    $archivePath = (Resolve-Path $BundlePath).Path
    Write-Info "Installing from local bundle: $archivePath"
  } else {
    $apiUrl = if ($Version -eq "latest") {
      "https://api.github.com/repos/$Repo/releases/latest"
    } else {
      "https://api.github.com/repos/$Repo/releases/tags/$Version"
    }
    Write-Info "Fetching release metadata from $apiUrl..."
    $release = Invoke-RestMethod -Uri $apiUrl -Headers @{ "User-Agent" = "aivis-studio-installer" }
    $zipAsset = $release.assets | Where-Object { $_.name -like "aivis-studio-v*-bundle.zip" } | Select-Object -First 1
    if (-not $zipAsset) {
      throw "Release $($release.tag_name) does not contain a bundle .zip asset."
    }
    $archivePath = Join-Path $tmpDir $zipAsset.name
    Write-Info "Downloading $($zipAsset.name)..."
    Invoke-WebRequest -Uri $zipAsset.browser_download_url -OutFile $archivePath -UseBasicParsing

    $sumsAsset = $release.assets | Where-Object { $_.name -eq "SHA256SUMS.txt" } | Select-Object -First 1
    if ($sumsAsset) {
      $sumsPath = Join-Path $tmpDir "SHA256SUMS.txt"
      Invoke-WebRequest -Uri $sumsAsset.browser_download_url -OutFile $sumsPath -UseBasicParsing
      $expectedLine = Get-Content $sumsPath | Where-Object { $_ -match ("\s+" + [regex]::Escape($zipAsset.name) + "$") } | Select-Object -First 1
      if ($expectedLine) {
        $expectedHash = ($expectedLine.Trim().Split(" ")[0]).ToLowerInvariant()
        $actualHash = (Get-FileHash -Path $archivePath -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actualHash -ne $expectedHash) {
          throw "SHA-256 checksum mismatch for $($zipAsset.name) (expected $expectedHash, got $actualHash)."
        }
        Write-Ok "Verified SHA-256 checksum."
      }
    }
  }

  $extractDir = Join-Path $tmpDir "extracted"
  New-Item -ItemType Directory -Path $extractDir -Force | Out-Null
  Write-Info "Extracting bundle..."
  if ($archivePath.EndsWith(".zip")) {
    Expand-Archive -Path $archivePath -DestinationPath $extractDir -Force
  } else {
    & tar -xzf $archivePath -C $extractDir
    if ($LASTEXITCODE -ne 0) { throw "Failed to extract $archivePath" }
  }

  $bundleRoot = Get-ChildItem -Path $extractDir -Directory | Select-Object -First 1
  if (-not $bundleRoot) {
    throw "Extracted archive did not contain an aivis-studio root folder."
  }

  if (Test-Path $InstallDir) {
    Write-Info "Updating existing installation at $InstallDir..."
    Remove-Item -Recurse -Force $InstallDir
  }
  $parentDir = Split-Path -Parent $InstallDir
  if ($parentDir -and -not (Test-Path $parentDir)) {
    New-Item -ItemType Directory -Path $parentDir -Force | Out-Null
  }
  Move-Item -Path $bundleRoot.FullName -Destination $InstallDir

  Write-Info "Installing runtime Node dependencies (aivis-studio)..."
  Push-Location $InstallDir
  try {
    & npm.cmd install --omit=dev --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm install failed in $InstallDir" }
  } finally {
    Pop-Location
  }

  $hfCliDir = Join-Path $InstallDir "submodules\hyperframes\packages\cli"
  if (Test-Path (Join-Path $hfCliDir "package.json")) {
    Write-Info "Installing bundled HyperFrames Studio & CLI runtime dependencies..."
    Push-Location $hfCliDir
    try {
      & npm.cmd install --omit=dev --no-audit --no-fund
      if ($LASTEXITCODE -ne 0) { throw "npm install failed in $hfCliDir" }
    } finally {
      Pop-Location
    }
  }

  $aivisDir = Join-Path $InstallDir "submodules\aivis"
  if (-not $SkipStage1 -and (Test-Path (Join-Path $aivisDir "pyproject.toml"))) {
    if (Get-Command uv -ErrorAction SilentlyContinue) {
      Write-Info "Bootstrapping bundled AIVIS Stage 1 Python environment (uv sync)..."
      Push-Location $aivisDir
      try {
        & uv sync
        if ($LASTEXITCODE -ne 0) {
          Write-Warn "uv sync exited with code $LASTEXITCODE; you can rerun 'uv sync' in $aivisDir later."
        }
      } finally {
        Pop-Location
      }
    } else {
      Write-Warn "uv not found on PATH; Stage 1 AIVIS is bundled at $aivisDir. Install uv (https://docs.astral.sh/uv/) to index raw videos locally."
    }
  }

  $binDir = Join-Path $InstallDir "bin"
  if (-not $NoPathUpdate) {
    $currentUserPath = [Environment]::GetEnvironmentVariable("Path", "User")
    $parts = if ($currentUserPath) { $currentUserPath.Split(";") } else { @() }
    if ($parts -notcontains $binDir) {
      $newPath = if ($currentUserPath) { "$currentUserPath;$binDir" } else { $binDir }
      [Environment]::SetEnvironmentVariable("Path", $newPath, "User")
      $env:Path = "$binDir;$env:Path"
      Write-Ok "Added $binDir to your user PATH."
    }
  }

  Write-Ok "Installed AIVIS Studio to $InstallDir"
  Write-Info "Running baseline configuration wizard..."
  $setupArgs = @((Join-Path $InstallDir "dist\cli.js"), "setup", "--global")
  if ($NonInteractive) {
    $setupArgs += "--non-interactive"
  }
  & node @setupArgs
} finally {
  if (Test-Path $tmpDir) {
    Remove-Item -Recurse -Force $tmpDir -ErrorAction SilentlyContinue
  }
}
