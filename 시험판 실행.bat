@echo off
cd /d "%~dp0"
python --version >nul 2>nul
if errorlevel 1 goto nopython
python tools\serve.py --open
pause
exit /b 0

:nopython
echo Python is not installed. Opening the download page: https://www.python.org/downloads/
start "" https://www.python.org/downloads/
pause
exit /b 1
