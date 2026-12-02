!macro customInstall
  Push $0
  Push $OUTDIR
  SetOutPath "$PLUGINSDIR"
  File "${BUILD_RESOURCES_DIR}\migrate-windows-shortcut.ps1"
  nsExec::ExecToLog /TIMEOUT=15000 `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -Command "try { & ([scriptblock]::Create([IO.File]::ReadAllText([IO.Path]::GetFullPath('migrate-windows-shortcut.ps1')))) -AppId '${APP_ID}' } catch { Write-Error $$_; exit 1 }"`
  Pop $0
  ${If} $0 != 0
    DetailPrint "Tuda shortcut migration returned $0."
  ${EndIf}
  Pop $0
  SetOutPath "$0"
  Pop $0
!macroend
