Set objShell = CreateObject("WScript.Shell")
On Error Resume Next
objShell.RegDelete "HKCU\Software\Microsoft\Windows\CurrentVersion\Run\PhoneChat"
On Error Goto 0
MsgBox "Disabled. PhoneChat will no longer start automatically.", 64, "PhoneChat"
