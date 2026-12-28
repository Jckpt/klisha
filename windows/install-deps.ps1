# Installs the programs that Klisha runs. The package of yt-dlp brings ffmpeg and deno, and `winget upgrade` renews them all.
winget install --id yt-dlp.yt-dlp --exact --source winget --accept-source-agreements --accept-package-agreements
# Nothing to renew is as good.
if ($LASTEXITCODE -notin 0, -1978335189, -1978335135) { throw "winget ended with error $LASTEXITCODE" }
foreach ($id in 'yt-dlp.FFmpeg', 'DenoLand.Deno') {
    winget list --id $id --exact --source winget --accept-source-agreements | Out-Null
    if ($LASTEXITCODE) { winget install --id $id --exact --source winget --accept-source-agreements --accept-package-agreements }
}
