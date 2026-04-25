Option Explicit

Dim shell, fso, root, cmd
Set shell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

root = fso.GetParentFolderName(WScript.ScriptFullName)
cmd = "cmd /c """ & root & "\start-local.cmd"""

' 0 = hidden window, False = do not wait
shell.Run cmd, 0, False

