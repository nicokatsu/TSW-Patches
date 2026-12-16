@echo off
setlocal
pushd "%~dp0" || exit /b 1
if defined TSW_PYTHON goto ready
set "TSW_PYTHON=%USERPROFILE%\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe"
if exist "%TSW_PYTHON%" goto ready
set "TSW_PYTHON=python"
:ready
if /i "%~1"=="test" goto tests
"%TSW_PYTHON%" -B -m tswfix %*
goto finish
:tests
"%TSW_PYTHON%" -B -m unittest discover -s tests -v
:finish
set "result=%ERRORLEVEL%"
popd
exit /b %result%
