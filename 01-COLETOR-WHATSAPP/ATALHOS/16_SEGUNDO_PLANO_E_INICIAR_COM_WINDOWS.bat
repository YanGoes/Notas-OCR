@echo off
setlocal
cd /d "%~dp0.."

rem Coleta em SEGUNDO PLANO: sem janela preta, com uma bolinha colorida perto
rem do relogio do Windows (verde = WhatsApp conectado, amarelo = atencao,
rem vermelho = parado). Botao direito na bolinha: abrir a Central, reiniciar,
rem robo do Conta Azul, ver logs, sair. Religa sozinha se o programa cair.
rem Tambem passa a abrir junto com o Windows.
rem Para desfazer o inicio automatico: Win+R, shell:startup, apague "VMac Coleta".

netstat -ano | findstr /R /C:":3211 .*LISTENING" >nul
if not errorlevel 1 (
  echo A coleta ja esta aberta numa janela. Feche aquela janela preta primeiro
  echo e rode este atalho de novo, para ela passar a rodar escondida.
  pause
  exit /b 1
)

powershell -NoProfile -ExecutionPolicy Bypass -File "ferramentas\instalar-inicio.ps1"
echo.
echo Pronto. Pode fechar esta janela.
timeout /t 8 >nul
