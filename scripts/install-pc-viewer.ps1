# Adds "Noti Viewer" to the Start menu and desktop. It opens in its own app window (Brave, or Edge if Brave is missing).
param([string]$Url = 'https://gueni.github.io/0028_noti/viewer.html')
$brave = @("$env:ProgramFiles\BraveSoftware\Brave-Browser\Application\brave.exe",
           "$env:LOCALAPPDATA\BraveSoftware\Brave-Browser\Application\brave.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
$browser = if ($brave) { $brave } else { "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe" }
$icon = "$env:LOCALAPPDATA\Noti\viewer.ico"
$ws = New-Object -ComObject WScript.Shell
foreach ($dir in @([Environment]::GetFolderPath('Programs'), [Environment]::GetFolderPath('Desktop'))) {
  $lnk = $ws.CreateShortcut((Join-Path $dir 'Noti Viewer.lnk'))
  $lnk.TargetPath = $browser
  $lnk.Arguments = "--app=$Url"
  $lnk.Description = 'View your Noti notes from Google Drive'
  if (Test-Path $icon) { $lnk.IconLocation = $icon }
  $lnk.Save()
  Write-Output "Created $(Join-Path $dir 'Noti Viewer.lnk')"
}
