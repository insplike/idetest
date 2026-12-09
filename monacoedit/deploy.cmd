@echo off
setlocal

rem ============================================================
rem Deploy runtime dependencies into the install directory.
rem Usage: deploy.cmd [release^|debug] [install_dir]
rem   arg1  build config, default: release
rem   arg2  install dir,  default: <project>\install
rem ============================================================

set "CFG=%~1"
if "%CFG%"=="" set "CFG=release"
if /i "%CFG%"=="release" goto :cfg_ok
if /i "%CFG%"=="debug" goto :cfg_ok
echo [ERROR] arg1 must be release or debug
exit /b 1
:cfg_ok

set "ROOT=%~dp0"
set "OUT=%~2"
if "%OUT%"=="" set "OUT=%ROOT%install"
set "SRC=%ROOT%dist\bin\%CFG%"
set "CEF_LIB=%ROOT%XHCefManagerlib\lib\release"
set "CEF_BIN=%ROOT%XHCefManagerlib\subprocess\release"
set "WEB=%ROOT%front\dist"

if not exist "%SRC%\monacoedit.exe" goto :no_src
if not exist "%CEF_LIB%\XHCefManager.dll" goto :no_cef
if not exist "%OUT%" mkdir "%OUT%"

rem 1) executable
xcopy /Y "%SRC%\monacoedit.exe" "%OUT%\" >nul || goto :fail

rem 2) XHCefManager host library
xcopy /Y "%CEF_LIB%\XHCefManager.dll" "%OUT%\" >nul || goto :fail

rem 3) CEF runtime (libcef.dll / *.pak / locales / subprocess) must sit next to the exe
xcopy /E /I /Y /D "%CEF_BIN%" "%OUT%" >nul || goto :fail

rem 4) front-end static assets, mapped as <exe>/web
if exist "%WEB%\index.html" (
    xcopy /E /I /Y /D "%WEB%" "%OUT%\web" >nul || goto :fail
) else (
    echo [WARN] %WEB%\index.html not found, skip web assets ^(run npm run build in front first^)
)

rem 4.5) ripgrep: optional search backend, placed next to the exe
if exist "%SRC%\rg.exe" (
    xcopy /Y "%SRC%\rg.exe" "%OUT%\" >nul || goto :fail
) else (
    echo [WARN] %SRC%\rg.exe not found, global search falls back to built-in scanner
)

rem 4.6) Lua API stubs scanned by the built-in language service
if exist "%ROOT%lua-api" (
    xcopy /E /I /Y /D "%ROOT%lua-api" "%OUT%\lua-api" >nul || goto :fail
)

rem 4.7) built-in Lua tool scripts, e.g. script/internal/apiexport.lua
if exist "%ROOT%script" (
    xcopy /E /I /Y /D "%ROOT%script" "%OUT%\script" >nul || goto :fail
)

rem 4.8) xhqlua interpreter bundle (Lua run/debug), layout: <exe>/interpreters/xhqlua
rem      source: %XHQLUA_HOME%, default the installed xhqluatide interpreter dir
set "XHQ_SRC=%XHQLUA_HOME%"
if not defined XHQ_SRC set "XHQ_SRC=C:\xhqluatide\interpreters\xhqlua"
if exist "%XHQ_SRC%\xhqlua.exe" (
    xcopy /E /I /Y /D "%XHQ_SRC%" "%OUT%\interpreters\xhqlua" >nul || goto :fail
) else (
    echo [WARN] xhqlua interpreter not found at %XHQ_SRC%, skip ^(set XHQLUA_HOME^)
)

rem 5) Qt runtime
set "WDQ="
if defined QTDIR if exist "%QTDIR%\bin\windeployqt.exe" set "WDQ=%QTDIR%\bin\windeployqt.exe"
if not defined WDQ for %%I in (windeployqt.exe) do set "WDQ=%%~$PATH:I"
if not defined WDQ if exist "D:\work\ide\qt_online\5.15.2\msvc2019\bin\windeployqt.exe" set "WDQ=D:\work\ide\qt_online\5.15.2\msvc2019\bin\windeployqt.exe"
if not defined WDQ (
    echo [WARN] windeployqt not found, copy Qt dlls manually ^(or set QTDIR^)
) else (
    "%WDQ%" --no-translations "%OUT%\monacoedit.exe" || goto :fail
)

echo.
echo [OK] deployed to %OUT%
exit /b 0

:no_src
echo [ERROR] %SRC%\monacoedit.exe not found, build %CFG% first
exit /b 1

:no_cef
echo [ERROR] %CEF_LIB%\XHCefManager.dll not found
exit /b 1

:fail
echo [ERROR] deploy failed, exit code %ERRORLEVEL%
exit /b 1
