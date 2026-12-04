@echo off
setlocal

rem Extract XHCefManagerlib_install.zip into .\XHCefManagerlib (via 7-Zip)

set "ZIP=D:\work\svn_work\DESKTOP_APP\tool_app\cefmanager\XHCefManagerlib_install.zip"
set "DEST=%~dp0XHCefManagerlib"

rem 7-Zip: prefer known install path, otherwise search PATH
set "SEVENZIP=D:\work\ide\7zip\install\7-Zip\7z.exe"
if not exist "%SEVENZIP%" for %%I in (7z.exe) do set "SEVENZIP=%%~$PATH:I"

if not exist "%ZIP%" (
    echo [ERROR] zip not found: %ZIP%
    exit /b 1
)

if not exist "%SEVENZIP%" (
    echo [ERROR] 7z.exe not found, please set SEVENZIP manually.
    exit /b 1
)

if not exist "%DEST%" mkdir "%DEST%"

rem x: extract with full paths, -y: assume yes, -o<dir>: output dir
"%SEVENZIP%" x "%ZIP%" -o"%DEST%" -y

rem 7-Zip: 0 = ok, 1 = warning (still extracted), >=2 = error
if errorlevel 2 (
    echo [ERROR] 7-Zip extract failed
    exit /b 1
)

echo [OK] extracted to %DEST%
dir /b "%DEST%"
exit /b 0
