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
$startMenuRoot = [Environment]::GetFolderPath('StartMenu')
if ([string]::IsNullOrWhiteSpace($startMenuRoot) -and -not [string]::IsNullOrWhiteSpace($env:APPDATA)) {
    $startMenuRoot = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu'
}
$startMenuDir = if ([string]::IsNullOrWhiteSpace($startMenuRoot)) { $null } else { Join-Path $startMenuRoot 'Programs' }
$iconPath = Join-Path $appDir 'assets\icon.ico'
$resolvedIcon = if (Test-Path $iconPath) { $iconPath } else { "$electronExe,0" }

$shell = New-Object -ComObject WScript.Shell
foreach ($targetDir in @($desktopDir, $startMenuDir)) {
    if ([string]::IsNullOrWhiteSpace($targetDir)) { continue }
    New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
    $shortcutPath = Join-Path $targetDir 'WinSight.lnk'
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $shortcut.TargetPath = $electronExe
    $shortcut.Arguments = "`"$appDir`""
    $shortcut.WorkingDirectory = $appDir
    $shortcut.Description = 'WinSight — Windows Diagnostic Detective'
    $shortcut.IconLocation = $resolvedIcon
    $shortcut.Save()
    Write-Output "Created shortcut: $shortcutPath -> $electronExe `"$appDir`" (icon: $resolvedIcon)"
}
