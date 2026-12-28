# Builds Klisha and puts it into the folder `Klisha` with libmpv, which no package has alone. `install-deps.ps1` gets the programs.
# Needs Blood, LLVM, the C++ build tools of Visual Studio with a Windows SDK, and Git. `-Zip` packs the folder as well.
param([string]$Out = (Join-Path $PSScriptRoot '..\Klisha'), [switch]$Zip)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'  # its bar makes downloads many times slower
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
Set-Location (Join-Path $PSScriptRoot '..')

$blood = (Get-Command blood -ErrorAction SilentlyContinue).Source
if (-not $blood) { $blood = Join-Path $env:LOCALAPPDATA 'Programs\Blood\bin\blood.exe' }
& $blood build klisha.main -o klisha.exe
if ($LASTEXITCODE) { throw 'Klisha could not be built' }

New-Item -ItemType Directory -Force $Out | Out-Null
$tmp = Join-Path ([IO.Path]::GetTempPath()) ("klisha-" + [guid]::NewGuid())
New-Item -ItemType Directory $tmp | Out-Null

# The newest release of a program, checked against the sum that GitHub has for it. What is in the folder already is kept.
function Get-Tool([string]$repo, [string]$name, [string[]]$files) {
    if (-not ($files | Where-Object { -not (Test-Path (Join-Path $Out $_)) })) { return }
    $headers = @{ 'User-Agent' = 'klisha-build' }
    if ($env:GH_TOKEN) { $headers.Authorization = "Bearer $env:GH_TOKEN" }
    $release = Invoke-RestMethod -UseBasicParsing -Headers $headers "https://api.github.com/repos/$repo/releases/latest"
    $asset = $release.assets | Where-Object { $_.name -match $name } | Select-Object -First 1
    if (-not $asset) { throw "$repo has no $name" }
    Write-Host "$($asset.name) from $repo"
    $file = Join-Path $tmp $asset.name
    Invoke-WebRequest -UseBasicParsing $asset.browser_download_url -OutFile $file
    if ("sha256:$((Get-FileHash $file).Hash)" -ne $asset.digest) { throw "$($asset.name) is not what $repo published" }
    $folder = "$file.d"
    New-Item -ItemType Directory $folder | Out-Null
    & "$env:SystemRoot\System32\tar.exe" -xf $file -C $folder
    if ($LASTEXITCODE) { throw "$($asset.name) could not be unpacked" }
    foreach ($f in $files) { Copy-Item (Get-ChildItem $folder -Recurse -Filter $f | Select-Object -First 1).FullName $Out }
}

try {
    Get-Tool 'shinchiro/mpv-winbuild-cmake' '^mpv-dev-x86_64-\d+-git-.*\.7z$' @('libmpv-2.dll')
} finally { Remove-Item -Recurse -Force $tmp }
Move-Item -Force klisha.exe (Join-Path $Out 'klisha.exe')
if ($Zip) { Compress-Archive -Force $Out 'klisha-windows.zip' }
Write-Host "Done: $(Join-Path $Out 'klisha.exe')"
