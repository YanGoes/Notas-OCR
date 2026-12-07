' Roda a subida diaria para o GitHub sem mostrar janela (usado pela tarefa
' agendada "VMac Backup Git", todo dia as 20h).
Set shell = CreateObject("WScript.Shell")
pasta = CreateObject("Scripting.FileSystemObject").GetParentFolderName(WScript.ScriptFullName)
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & pasta & "\backup-git-diario.ps1""", 0, False
