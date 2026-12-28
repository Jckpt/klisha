# Lets a browser open links in Klisha with `klisha://open?url=`, as `browser/klisha.user.js` does. Only for this user; `-Remove` undoes it.
param([string]$App = (Join-Path $PSScriptRoot '..\Klisha\klisha.exe'), [switch]$Remove)
$ErrorActionPreference = 'Stop'
$key = 'HKCU:\Software\Classes\klisha'
if ($Remove) { if (Test-Path $key) { Remove-Item -Recurse $key }; return }
$App = (Resolve-Path $App).ProviderPath
New-Item -Force "$key\shell\open\command" | Out-Null
Set-Item $key 'URL:Klisha'
New-ItemProperty -Force $key 'URL Protocol' -Value '' | Out-Null
Set-Item "$key\shell\open\command" "`"$App`" `"%1`""
Write-Host "klisha:// opens $App"
