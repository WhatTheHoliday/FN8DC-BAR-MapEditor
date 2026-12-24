@echo off
call "%~dp0Start BAR Map Editor.cmd" --stop %*
exit /b %ERRORLEVEL%
