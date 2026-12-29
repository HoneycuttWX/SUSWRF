# SUS-WRF (atmos-wrf)

Maintained and further developed by contributors

A simple GPU-based app that runs a modified version of WRF, with a 3-D storm chasing mode. It can run ERA5, HRRR and single-sounding storms.

## What you need

- Windows
- 8 GB of memory
- An NVIDIA graphics card, GTX 10 series or newer, with at least 4 GB of graphics memory and an up-to-date driver
- Internet for setup, a download of about 3.7 GB

No suitable NVIDIA card? It can run on the processor instead, much more slowly. That needs 8 or more cores with AVX2 and 16 GB of memory, and downloads about 0.4 GB. For AMD cards, see [docs/AMD.md](docs/AMD.md).

You don't need to install Python. Setup gets its own copy if the PC doesn't have the right version.

## Download

1. Open the [latest release](https://github.com/HoneycuttWX/SUSWRF/releases/latest) and download **Source code (zip)**.
2. Right-click the zip and choose **Extract All...**. Don't run it from inside the zip.
3. Use a short folder such as `C:\SUSWRF`. Setup stops if the folder's path is too long.

## Install and run

1. Open the extracted folder and double-click **`Setup.cmd`**. It checks your PC, then downloads what it needs. Expect 5 to 25 minutes.
2. When it says "Setup finished", double-click **`Atmos-WRF.cmd`**. The viewer opens in your browser.
3. If Windows asks whether Python may use the network, allow it on private networks. This lets other computers on your network connect.
4. Keep the black window open while you use the app. Close it to stop.

If the browser doesn't open, go to http://127.0.0.1:8830.

If Windows shows "Windows protected your PC", that is because the files came from the internet. Click **More info**, then **Run anyway** if you trust this download.

### Just want to chase?

Double-click **`Chase-Test.cmd`**. It opens straight into chase mode with a built-in test storm, so no model run is needed. Pick a car and press **Drive**.

The first start compiles shaders, so **Drive** stays grey for about 20 seconds on an RTX 4070 Ti, and longer on slower PCs. Press **H** for the menu and settings.

### Snow and wildfires (test)

In the **Fire** tab, press **Pyrocumulus**, **Crown fire** or **Set up a fire-weather run**, then **Launch run**. The **Snow** tab does the same for lake-effect snow and blizzards. Both are off unless you turn them on. For looking and learning only: never use them to decide anything about a real fire or storm. The [changelog](CHANGELOG.md) lists the limits.

## Update

`Atmos-WRF.cmd`, `Chase-Test.cmd` and, on Linux, `Atmos-WRF-AMD.sh` check GitHub for a newer release each time they start, and install it before the app opens. The download is about 60 MB. If you are offline or the update fails, the version you have starts as usual.

Your saved runs, setups, imported soundings and ERA5 files are kept. Changes you made to the app's own files are not: the replaced version stays in `.update\previous` until the next update.

To switch updates off, set the environment variable `ARHTMODELVIEWER_NO_UPDATE` to `1`. A folder made with `git clone` never updates itself.

Version 3.5 and older can't update themselves. Download the new version once and extract it to a new folder. Versions share one install, so only what changed is downloaded. Your saved runs stay in the old version's `output` folder.

## If something goes wrong

- **"Has to be unpacked first":** you opened it from inside the zip. Extract it first.
- **Path too long:** move the folder somewhere short, such as `C:\SUSWRF`.
- **GPU test failed:** update your [NVIDIA driver](https://www.nvidia.com/drivers), restart the PC and run `Setup.cmd` again.
- **Setup stopped partway:** run `Setup.cmd` again. It only fetches what is missing.
- **Something looks wrong in chase mode:** press **H**, then **Bug report**. It saves one file on your PC, which you can send us on Discord. Nothing is uploaded.

## More

- [What's new](CHANGELOG.md)
- [Using ERA5 data](era5-input/README.txt)
- [Licence](LICENSE) and [credits for data and models](NOTICE)

Credits to ArWen-WRF, WAZAP, Sprzzy, Garammaslala
