; PhoneChat installer - no admin rights needed, installs for the current user only.
!include "MUI2.nsh"

Name "PhoneChat"
OutFile "PhoneChat-Setup.exe"
InstallDir "$LOCALAPPDATA\PhoneChat"
RequestExecutionLevel user
SetCompressor /SOLID lzma

Var StartMenuFolder

!define MUI_ABORTWARNING
!define MUI_ICON "icon.ico"
!define MUI_WELCOMEPAGE_TITLE "PhoneChat Setup"
!define MUI_WELCOMEPAGE_TEXT "Chat between your computer and your phone: text, photos, videos and files, over your local Wi-Fi only - no internet data used.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\PhoneChat.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Run PhoneChat now"

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!define MUI_STARTMENUPAGE_REGISTRY_ROOT "HKCU"
!define MUI_STARTMENUPAGE_REGISTRY_KEY "Software\PhoneChat"
!define MUI_STARTMENUPAGE_REGISTRY_VALUENAME "StartMenuFolder"
!insertmacro MUI_PAGE_STARTMENU Application $StartMenuFolder
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH

!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES

!insertmacro MUI_LANGUAGE "English"

Section "PhoneChat (required)" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  File "PhoneChat.exe"
  File "start-hidden.vbs"
  File "enable-autostart.vbs"
  File "disable-autostart.vbs"
  File "README.txt"

  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\PhoneChat" "InstallDir" "$INSTDIR"

  !insertmacro MUI_STARTMENU_WRITE_BEGIN Application
    CreateDirectory "$SMPROGRAMS\$StartMenuFolder"
    CreateShortcut "$SMPROGRAMS\$StartMenuFolder\PhoneChat.lnk" "$INSTDIR\PhoneChat.exe"
    CreateShortcut "$SMPROGRAMS\$StartMenuFolder\Enable autostart.lnk" "wscript.exe" '"$INSTDIR\enable-autostart.vbs"'
    CreateShortcut "$SMPROGRAMS\$StartMenuFolder\Disable autostart.lnk" "wscript.exe" '"$INSTDIR\disable-autostart.vbs"'
    CreateShortcut "$SMPROGRAMS\$StartMenuFolder\Uninstall PhoneChat.lnk" "$INSTDIR\Uninstall.exe"
  !insertmacro MUI_STARTMENU_WRITE_END
  CreateShortcut "$DESKTOP\PhoneChat.lnk" "$INSTDIR\PhoneChat.exe"

  ; "Apps & features" entry so Windows' own uninstall list works too
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhoneChat" "DisplayName" "PhoneChat"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhoneChat" "UninstallString" "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhoneChat" "InstallLocation" "$INSTDIR"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhoneChat" "NoModify" 1
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhoneChat" "NoRepair" 1
SectionEnd

Section "Start automatically with Windows (changeable anytime from the Start menu)" SecAutostart
  ExecWait 'wscript.exe "$INSTDIR\enable-autostart.vbs"'
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecMain} "The program itself. Required."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAutostart} "PhoneChat will run quietly in the background as soon as Windows starts, with no window or browser popup. You can turn this on or off anytime from the Start menu."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

Section "Uninstall"
  ExecWait 'wscript.exe "$INSTDIR\disable-autostart.vbs"'

  MessageBox MB_YESNO "Also delete your chat history and received files?$\r$\n(Choosing No keeps them in $INSTDIR\data and \received in case you reinstall later)" IDYES deleteData IDNO keepData
  deleteData:
    RMDir /r "$INSTDIR\data"
    RMDir /r "$INSTDIR\received"
  keepData:

  Delete "$INSTDIR\PhoneChat.exe"
  Delete "$INSTDIR\start-hidden.vbs"
  Delete "$INSTDIR\enable-autostart.vbs"
  Delete "$INSTDIR\disable-autostart.vbs"
  Delete "$INSTDIR\README.txt"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"

  !insertmacro MUI_STARTMENU_GETFOLDER Application $StartMenuFolder
  RMDir /r "$SMPROGRAMS\$StartMenuFolder"
  Delete "$DESKTOP\PhoneChat.lnk"
  DeleteRegKey HKCU "Software\PhoneChat"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\PhoneChat"
SectionEnd
