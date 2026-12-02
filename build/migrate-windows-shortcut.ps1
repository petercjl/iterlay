param(
    [Parameter(Mandatory = $true)]
    [string]$AppId,
    [string]$ProgramsDirectory = [Environment]::GetFolderPath('Programs'),
    [string]$BackupDirectory = (Join-Path $env:LOCALAPPDATA 'Tuda\shortcut-backups')
)
$ErrorActionPreference = 'Stop'

$legacy = Get-Item -LiteralPath (Join-Path $ProgramsDirectory 'Electron.lnk') -ErrorAction SilentlyContinue
if ($null -eq $legacy -or $legacy.PSIsContainer -or ($legacy.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    return
}

$shell = New-Object -ComObject Shell.Application
$shortcut = $shell.NameSpace($ProgramsDirectory).ParseName($legacy.Name)
if ($null -eq $shortcut -or $shortcut.ExtendedProperty('System.AppUserModel.ID') -cne $AppId) {
    return
}

$target = $shortcut.ExtendedProperty('System.Link.TargetParsingPath')
if ([IO.Path]::GetFileName($target) -ine 'electron.exe') {
    return
}

[void][IO.Directory]::CreateDirectory($BackupDirectory)
$backup = Join-Path $BackupDirectory ('Electron-' + [Guid]::NewGuid().ToString('N') + '.lnk')
[IO.File]::Move($legacy.FullName, $backup)
Write-Output 'Backed up the legacy Tuda development shortcut.'
