@echo off
rem Chase-Test (3.3.2-test): the same as Atmos-WRF.cmd, but the browser opens straight into chase mode.
rem With no run loaded, chase mode drives under its built-in test storm (no model needed): pick a car and press Drive.
rem Atmos-WRF: starts the model (GPU or CPU) with Level II export and GR2Analyst polling, and opens
rem the viewer.  The polling feed is also shared with other computers on the network (LAN, or a VPN such
rem as Tailscale): in GR2Analyst there, File - Configure Polling - Add http://<this PC's address>:8830/poll/
rem (the Radars tab and this window show it).  Windows asks once whether Python may use the network:
rem allow it on private networks.  The first run on a PC runs Setup.cmd by itself.
cd /d "%~dp0"
set PYTHONUTF8=1
rem the webgpu test branch stays as it is: a release would put the WebGL2-only version over it
set ARHTMODELVIEWER_NO_UPDATE=1
if not exist "update.ps1" goto :notunpacked
rem a newer release on GitHub is installed first (update.ps1).  Kept on one line: the update replaces this very file,
rem and cmd would go on reading the new one from the middle
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1" & if errorlevel 20 (pause & exit /b 1) else if errorlevel 10 ("%~f0" %* & exit /b)
rem there only while files are being swapped: never start on half of each version
if exist ".update\journal.txt" (echo The last update was cut off. Start this again to put the previous version back. & pause & exit /b 1)
rem after the update: it puts this folder back if the last one was cut off
if not exist "arhtmodelviewer\__init__.py" goto :notunpacked
rem one runtime for every version on this PC (runtime-link.ps1): a new version links to it instead of
rem downloading it again, and runs setup only for packages it changed
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0runtime-link.ps1" -Project "%~dp0." >nul
if not exist "runtime\venv\Scripts\python.exe" call Setup.cmd /auto || exit /b 1
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0runtime-link.ps1" -Project "%~dp0." -Check
if errorlevel 1 call Setup.cmd /auto || exit /b 1
rem on a PC with two GPUs, the default browser set to High performance (gpu-pref.ps1: never stops the launch)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0gpu-pref.ps1"
"runtime\venv\Scripts\python.exe" -m arhtmodelviewer serve 8830 --lan --chase %*
pause
exit /b 0

:notunpacked
echo Atmos-WRF has to be unpacked first: right-click the zip, "Extract All...", then run
echo "Atmos-WRF.cmd" from the extracted folder.
pause
exit /b 1
