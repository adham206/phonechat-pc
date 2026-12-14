Set objShell = CreateObject("WScript.Shell")
installDir = objShell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\PhoneChat"
objShell.RegWrite "HKCU\Software\Microsoft\Windows\CurrentVersion\Run\PhoneChat", "wscript.exe """ & installDir & "\start-hidden.vbs""", "REG_SZ"
MsgBox "Enabled. PhoneChat will now start automatically every time you turn on this computer.", 64, "PhoneChat"
