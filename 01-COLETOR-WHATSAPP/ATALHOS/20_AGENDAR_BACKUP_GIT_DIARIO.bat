@echo off
setlocal
cd /d "%~dp0.."

rem Agenda a subida diaria do projeto para o GitHub, todo dia as 20h.
rem Sem alteracoes no dia: nao sobe nada. Log: dados\logs\backup-git.log
rem Se o PC estiver desligado as 20h, roda assim que ele for ligado.
rem Para desfazer: Agendador de Tarefas do Windows > apague "VMac Backup Git".

powershell -NoProfile -ExecutionPolicy Bypass -Command ^
  "$vbs = (Resolve-Path 'ferramentas\backup-git-diario.vbs').Path;" ^
  "$acao = New-ScheduledTaskAction -Execute 'wscript.exe' -Argument ('\"' + $vbs + '\"');" ^
  "$quando = New-ScheduledTaskTrigger -Daily -At '20:00';" ^
  "$opcoes = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Minutes 30);" ^
  "Register-ScheduledTask -TaskName 'VMac Backup Git' -Action $acao -Trigger $quando -Settings $opcoes -Description 'Sobe as alteracoes do projeto para o GitHub (so se houver).' -Force | Out-Null;" ^
  "Write-Output 'Agendado: todo dia as 20h (tarefa VMac Backup Git).'"
pause
