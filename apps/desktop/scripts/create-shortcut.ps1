$ErrorActionPreference = 'Stop'

$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '..\..\..')).Path
$appDir = Join-Path $repoRoot 'apps\desktop'
$electronExe = Join-Path $appDir 'node_modules\.bin\..\electron\dist\electron.exe'

if (-not (Test-Path $electronExe)) {
    $resolved = node -e "console.log(require.resolve('electron/dist/electron.exe', { paths: ['$($appDir.Replace('\','\\'))'] }))" 2>$null
    if ($resolved) {
        $electronExe = $resolved.Trim()
    }
}

if (-not (Test-Path $electronExe)) {
    $electronExe = (node -e "const r = require('module').createRequire('$($appDir.Replace('\','\\'))\\package.json'); console.log(r('electron'));").Trim()
}

$desktopDir = [Environment]::GetFolderPath('Desktop')
if ([string]::IsNullOrWhiteSpace($desktopDir)) {
    $desktopDir = Join-Path $env:USERPROFILE 'Desktop'
}
$shortcutPath = Join-Path $desktopDir 'WinSight.lnk'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $electronExe
$shortcut.Arguments = "`"$appDir`""
$shortcut.WorkingDirectory = $appDir
$shortcut.Description = 'WinSight — Windows Diagnostic Detective'
$iconPath = Join-Path $appDir 'assets\icon.ico'
$shortcut.IconLocation = if (Test-Path $iconPath) { $iconPath } else { "$electronExe,0" }
$shortcut.Save()

Write-Output "Created shortcut: $shortcutPath -> $electronExe `"$appDir`""
