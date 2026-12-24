@echo off
setlocal
title FN8DC BAR Map Editor
pushd "%~dp0" || (
    echo Could not open the editor folder.
    pause
    exit /b 1
)

"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0Start-Editor.ps1" %*
set "BAR_EDITOR_EXIT=%ERRORLEVEL%"
popd
if not "%BAR_EDITOR_EXIT%"=="0" pause
exit /b %BAR_EDITOR_EXIT%
