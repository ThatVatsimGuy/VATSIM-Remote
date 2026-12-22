; VATSIM Remote installer. For the current Windows user only, so it never asks for an administrator.
; Built by scripts/package.mjs, which passes VERSION, STAGE and OUT.
Unicode true
!include MUI2.nsh
!include LogicLib.nsh
!include x64.nsh
!include WinVer.nsh
!include FileFunc.nsh

!define APP "VATSIM Remote"
!define KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\VATSIM-Remote"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"

; Files are added relative to the prepared folder, which works the same on Windows and Linux.
!cd "${STAGE}"

Name "${APP}"
OutFile "${OUT}"
InstallDir "$LOCALAPPDATA\Programs\VATSIM Remote"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "${APP} ${VERSION}"
VIProductVersion "${VERSION}.0"
VIAddVersionKey ProductName "${APP}"
VIAddVersionKey FileDescription "${APP} Setup"
VIAddVersionKey FileVersion "${VERSION}"
VIAddVersionKey ProductVersion "${VERSION}"
VIAddVersionKey LegalCopyright "VATSIM Remote contributors"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_FINISHPAGE_TITLE "VATSIM Remote is installed"
!define MUI_FINISHPAGE_TEXT "The next page helps you connect vPilot and your iPhone."
!define MUI_FINISHPAGE_RUN "$INSTDIR\VATSIM Remote.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open VATSIM Remote"
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE English

Function .onInit
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "VATSIM Remote needs 64-bit Windows 11 or Windows 10." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

!macro StopApp
  ${If} ${FileExists} "$INSTDIR\VATSIM Remote.exe"
    ExecWait '"$INSTDIR\VATSIM Remote.exe" --quit'
    Sleep 2500
    nsExec::Exec 'taskkill /F /IM "VATSIM Remote.exe"'
    Pop $0
    Sleep 500
  ${EndIf}
!macroend

Section
  !insertmacro StopApp

  ; Versions 1.x ran from C:\VATSIM-Remote in a visible window. Stop that copy and its autostart,
  ; but leave its folder alone. Pairings are shared, so nothing has to be paired again.
  ${If} ${FileExists} "$SMSTARTUP\VATSIM Remote.lnk"
    Delete "$SMSTARTUP\VATSIM Remote.lnk"
    nsExec::Exec `"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -Command "Get-CimInstance Win32_Process | Where-Object { $$_.Name -eq 'node.exe' -and $$_.CommandLine -like '*VATSIM-Remote\app\server.mjs*' } | ForEach-Object { Stop-Process -Id $$_.ProcessId -Force }"`
    Pop $0
  ${EndIf}

  ; Only program files live here. Settings are in %LOCALAPPDATA%\VATSIM-Remote and are not touched.
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\runtime"
  SetOutPath "$INSTDIR"
  ClearErrors
  File /r "*"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "Some files are in use. Close VATSIM Remote and run Setup again." /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateShortcut "$DESKTOP\VATSIM Remote.lnk" "$INSTDIR\VATSIM Remote.exe"
  CreateShortcut "$SMPROGRAMS\VATSIM Remote.lnk" "$INSTDIR\VATSIM Remote.exe"
  WriteRegStr HKCU "${RUNKEY}" "VATSIM Remote" '"$INSTDIR\VATSIM Remote.exe" --background'

  WriteRegStr HKCU "${KEY}" "DisplayName" "${APP}"
  WriteRegStr HKCU "${KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${KEY}" "DisplayIcon" "$INSTDIR\VATSIM Remote.exe"
  WriteRegStr HKCU "${KEY}" "Publisher" "VATSIM Remote contributors"
  WriteRegStr HKCU "${KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKCU "${KEY}" "EstimatedSize" $0

  ; A silent update restarts by itself. The page in the browser reconnects.
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/UPDATE" $1
  ${IfNot} ${Errors}
    Exec '"$INSTDIR\VATSIM Remote.exe" --background'
  ${EndIf}
SectionEnd

Section Uninstall
  !insertmacro StopApp
  DeleteRegValue HKCU "${RUNKEY}" "VATSIM Remote"
  DeleteRegKey HKCU "${KEY}"
  Delete "$DESKTOP\VATSIM Remote.lnk"
  Delete "$SMPROGRAMS\VATSIM Remote.lnk"
  RMDir /r "$INSTDIR\app"
  RMDir /r "$INSTDIR\runtime"
  Delete "$INSTDIR\VATSIM Remote.exe"
  Delete "$INSTDIR\THIRD-PARTY-NOTICES.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete your pairings and settings? Choose No if you plan to install VATSIM Remote again." /SD IDNO IDNO keep
    RMDir /r "$LOCALAPPDATA\VATSIM-Remote"
  keep:
SectionEnd
