@echo off
cd /d "%~dp0"
if exist "C:\Python315\pythonw.exe" (
    start "" "C:\Python315\pythonw.exe" "%~dp0app.py"
) else (
    where pythonw >nul 2>nul
    if %errorlevel%==0 (
        start "" pythonw "%~dp0app.py"
    ) else (
        python "%~dp0app.py"
    )
)
