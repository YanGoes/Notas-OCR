@echo off
setlocal
cd /d "%~dp0.."
echo.
echo  CONECTAR A CONTA OFICIAL DO CONTA AZUL
echo  1) Gerar o link para o chefe autorizar
echo  2) Colar o endereco que ele mandou de volta
echo.
set /p OPCAO=Escolha 1 ou 2: 
if "%OPCAO%"=="1" node ferramentas\efetivar-conta-azul-oficial.js link
if "%OPCAO%"=="2" (
  set /p ENDERECO=Cole o endereco inteiro e aperte Enter: 
  call node ferramentas\efetivar-conta-azul-oficial.js "%%ENDERECO%%"
)
echo.
pause
