Set objShell = CreateObject("WScript.Shell")
objShell.Run """" & objShell.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\PhoneChat\PhoneChat.exe"" --no-browser", 0, False
