$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $root

Write-Host '[1/3] Running frontend tests and production build...' -ForegroundColor Cyan
npm.cmd run test
npm.cmd run build

Write-Host '[2/3] Compiling Tauri 2 Rust release binary (yukine-notes.exe)...' -ForegroundColor Cyan
$env:CARGO_INCREMENTAL = '0'
cargo build --release --offline -j 2 --features custom-protocol --manifest-path "$root\src-tauri\Cargo.toml"

Write-Host '[3/3] Copying executable into release\雪音筆記\雪音筆記.exe...' -ForegroundColor Cyan
$releaseDir = Join-Path $root 'release\雪音筆記'
New-Item -ItemType Directory -Force -Path $releaseDir | Out-Null
Copy-Item (Join-Path $root 'src-tauri\target\release\yukine-notes.exe') (Join-Path $releaseDir '雪音筆記.exe') -Force

Write-Host "Done! Portable build is ready at: $releaseDir\雪音筆記.exe" -ForegroundColor Green
