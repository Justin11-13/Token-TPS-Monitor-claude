@echo off
rem ---------------------------------------------------------------------------
rem  Sign in to the Codex CLI or the Claude Code CLI without typing a command.
rem
rem  Double-click this file and choose, or use the Sign in button in the
rem  dashboard (Settings, CLI setup), which runs: login.bat codex | claude
rem
rem  It only starts the provider's own sign-in. Your browser opens, you sign in
rem  there, and the CLI keeps the result itself. No password, token or account
rem  detail passes through this file or through AI Usage Monitor.
rem ---------------------------------------------------------------------------
setlocal EnableExtensions DisableDelayedExpansion
title AI Usage Monitor - Sign in

rem  The dashboard passes the CLI it already found. It is only valid for the one named below.
set "CLI=%AIUM_LOGIN_CLI%"
if /i "%~1"=="codex" goto codex
if /i "%~1"=="claude" goto claude
set "CLI="

:menu
cls
echo.
echo   Sign in to:
echo.
echo     1  Codex
echo     2  Claude Code
echo     3  Close this window
echo.
"%SystemRoot%\System32\choice.exe" /c 123 /n /m "  Press 1, 2 or 3: "
if errorlevel 3 exit /b 0
if errorlevel 2 goto claude
if errorlevel 1 goto codex
exit /b 1

:codex
set "NAME=Codex"
set "ARGS=login"
if defined CLI goto run
for /f "delims=" %%P in ('%SystemRoot%\System32\where.exe codex.exe codex.cmd 2^>nul') do if not defined CLI set "CLI=%%P"
if not defined CLI if exist "%APPDATA%\npm\codex.cmd" set "CLI=%APPDATA%\npm\codex.cmd"
if not defined CLI for /f "delims=" %%D in ('dir /b /ad /o-d "%LOCALAPPDATA%\OpenAI\Codex\bin" 2^>nul') do if not defined CLI if exist "%LOCALAPPDATA%\OpenAI\Codex\bin\%%D\codex.exe" set "CLI=%LOCALAPPDATA%\OpenAI\Codex\bin\%%D\codex.exe"
if not defined CLI if exist "%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe" set "CLI=%LOCALAPPDATA%\Programs\OpenAI\Codex\bin\codex.exe"
if defined CLI goto run
goto missing

:claude
set "NAME=Claude Code"
set "ARGS=auth login"
if defined CLI goto run
for /f "delims=" %%P in ('%SystemRoot%\System32\where.exe claude.exe claude.cmd 2^>nul') do if not defined CLI set "CLI=%%P"
if not defined CLI if exist "%USERPROFILE%\.local\bin\claude.exe" set "CLI=%USERPROFILE%\.local\bin\claude.exe"
if not defined CLI for /f "delims=" %%F in ('dir /b /s /a-d "%APPDATA%\Claude\claude-code\claude.exe" 2^>nul') do set "CLI=%%F"
if defined CLI goto run
goto missing

:run
title AI Usage Monitor - Sign in to %NAME%
cls
echo.
echo   Sign in to %NAME%
echo   ------------------------------------------------------------
echo   1. Your browser opens the %NAME% sign-in page.
echo   2. Sign in there and allow access.
echo   3. Come back here. This window closes by itself.
echo.
echo   To cancel, close this window.
echo   ------------------------------------------------------------
echo.
ver >nul
call "%CLI%" %ARGS%
set "CODE=%ERRORLEVEL%"
echo.
if not "%CODE%"=="0" goto failed
echo   Done. %NAME% is signed in. You can go back to the dashboard.
echo.
"%SystemRoot%\System32\timeout.exe" /t 5 >nul 2>&1
exit /b 0

:failed
echo   Sign-in was not completed (code %CODE%). Nothing was changed by this file.
echo   Close this window and press Sign in again to retry.
echo.
pause
exit /b %CODE%

:missing
echo.
echo   The %NAME% CLI was not found on this PC.
echo.
echo   To install it, open PowerShell from the Start menu, paste this line and press Enter:
echo.
rem  The providers' own commands, the same ones the dashboard shows (frontend/src/lib/cli-login.ts).
if "%NAME%"=="Codex" echo     powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"
if "%NAME%"=="Claude Code" echo     irm https://claude.ai/install.ps1 ^| iex
echo.
echo   Then run this file again.
echo.
pause
exit /b 2
