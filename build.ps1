# Packs web/ and compiles the firmware. Results go to build\. Flashes nothing.
#   .\build.ps1                       needs Node.js and arduino-cli (or the Arduino IDE) with the esp32 core
#   .\build.ps1 -Config my-cli.yaml   uses another arduino-cli configuration
# Other systems: the same steps by hand are in docs/INSTALL.md.
param([string]$Config = "$PSScriptRoot\local\arduino-cli.yaml")
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot
$ide = "$env:LOCALAPPDATA\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe"
$found = Get-Command arduino-cli -ErrorAction SilentlyContinue
$cli = if ($found) { $found.Source } elseif (Test-Path $ide) { $ide } else { throw 'arduino-cli was not found. See docs/INSTALL.md' }
$options = @(if (Test-Path $Config) { '--config-file', $Config })
$work = Join-Path ([IO.Path]::GetTempPath()) 'zoom_remote_build'

if (-not (Test-Path "$root\firmware\zoom_remote\tls_cert.h")) {
  node "$root\tools\make_cert.mjs"; if ($LASTEXITCODE) { throw 'Making the certificate failed' }
}
node "$root\tools\build_web.mjs"; if ($LASTEXITCODE) { throw 'Packing the page failed' }
& $cli @options compile --warnings all --build-path $work `
  -b 'esp32:esp32:esp32s3:FlashSize=16M,PSRAM=opi,PartitionScheme=app3M_fat9M_16MB,CDCOnBoot=default,DebugLevel=info' "$root\firmware\zoom_remote"
if ($LASTEXITCODE) { throw 'Compiling failed' }
New-Item -ItemType Directory -Force "$root\build" | Out-Null
Copy-Item "$work\zoom_remote.ino.merged.bin" "$root\build\zoom_remote_full.bin"
Copy-Item "$work\zoom_remote.ino.bin" "$root\build\zoom_remote_update.bin"
Get-Item "$root\build\*.bin" | Select-Object Name, Length
