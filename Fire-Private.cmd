@echo off
rem Private wildfire build.  It uses the runtime that is already here and never updates or changes it, or the app.
rem Port 8843, so it can be told apart from a normal Atmos-WRF.
rem   Fire-Private.cmd              the main page: the Fire tab
rem Whiteout and fire driving without a run: http://127.0.0.1:8843/chase?scene=snow  and  ?scene=fire
cd /d "%~dp0"
set PYTHONUTF8=1
if not exist "arhtmodelviewer\__init__.py" goto :notunpacked
if not exist "runtime\venv\Scripts\python.exe" goto :noruntime
"runtime\venv\Scripts\python.exe" -m arhtmodelviewer serve 8843 %*
pause
exit /b 0

:notunpacked
echo The app's files were not found next to this one. Run it from the folder of the private build.
pause
exit /b 1

:noruntime
echo No runtime was found here (runtime\venv). It should be a link to an ArWen 3.1.1 runtime.
echo This file does not set one up, because that would change the runtime shared by every version on this PC.
pause
exit /b 1
