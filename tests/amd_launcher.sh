#!/usr/bin/env bash
# Atmos-WRF-AMD.sh on simulated PCs: no AMD card, ROCm, password or download needed.  On Linux or in WSL2:
#   bash tests/amd_launcher.sh
# Every program that would change the PC (sudo, apt-get, dpkg, curl, pip ...) is a stand-in that writes down its call.
set -uo pipefail
REPO="$(cd "$(dirname "$0")/.." && pwd)"; ALL="$(mktemp -d)"; trap 'rm -rf "$ALL"' EXIT
REAL_PY="$(command -v python3)"; REAL_SHA="$(command -v sha256sum)"; export REAL_PY REAL_SHA
passed=0 failed=0 APP=app

agent() {   # number, gfx, name, MB, APU or nothing: one GPU as rocminfo prints it
  printf '*******                  \nAgent %s                  \n*******                  \n' "$1"
  printf '  Name:                    %-34s\n  Uuid:                    GPU-1\n  Marketing Name:          %-34s\n' "$2" "$3"
  printf '  Device Type:             GPU   \n  Memory Properties:       %s\n  Pool Info:               \n' "${5:-}"
  printf '    Pool 1                   \n      Segment:                 GLOBAL; FLAGS: COARSE GRAINED\n'
  printf '      Size:                    %s(0x1) KB  \n  ISA Info:                \n    ISA 1                    \n' $(($4 * 1024))
  printf '      Name:                    amdgcn-amd-amdhsa--%s\n' "$2"
}
cpu() { printf 'Agent 1                  \n  Name:                    AMD Ryzen 9 7950X\n  Marketing Name:          AMD Ryzen 9 7950X\n  Device Type:             CPU\n      Size:                    65000000(0x1) KB\n'; }

pc() {      # pc linux|wsl: a new simulated PC with ROCm 7.2.4 and one RX 7900 XTX
  T="$(mktemp -d "$ALL/pc.XXXX")"; export T
  mkdir -p "$T/bin" "$T/home" "$T/app/arhtmodelviewer" "$T/sys/dev" "$T/sys/etc" "$T/sys/proc/sys/kernel" "$T/sys/sys/class/drm/card0/device"
  cp "$REPO/Atmos-WRF-AMD.sh" "$REPO/requirements-cpu.txt" "$REPO/constraints.txt" "$REPO/update.py" "$T/app/"; : > "$T/app/arhtmodelviewer/__init__.py"
  printf 'ID=ubuntu\nVERSION_ID="24.04"\n' > "$T/sys/etc/os-release"; : > "$T/log"
  if [ "$1" = wsl ]; then echo 6.6-microsoft-standard-WSL2 > "$T/sys/proc/sys/kernel/osrelease"; : > "$T/sys/dev/dxg"
  else echo 6.8.0-generic > "$T/sys/proc/sys/kernel/osrelease"; : > "$T/sys/dev/kfd"; echo 0x1002 > "$T/sys/sys/class/drm/card0/device/vendor"; fi
  rocm 7.2.4; [ "$1" = linux ] || : > "$T/rocm/lib/librocdxg.so"
  { cpu; agent 2 gfx1100 "AMD Radeon RX 7900 XTX" 24560; } > "$T/rocminfo.txt"
  echo "AMD Radeon RX 7900 XTX" > "$T/windows.txt"
  doctor ""
  stub sudo 'exec "$@"'; stub usermod; stub install; stub gpg
  stub dpkg '[ "$1" = -i ] || { rm -f "$T/cutoff"; exit 0; }; mkdir -p "$ROCM_PATH/lib"; : > "$ROCM_PATH/lib/librocdxg.so"'
  stub dpkg-query '[ -f "$T/missing" ] && grep -qx "${@: -1}" "$T/missing" && exit 1; echo "install ok installed"'
  stub apt-get '[ ! -f "$T/aptfails" ] && [ ! -f "$T/cutoff" ] || exit 100; case "$*" in *rocm-hip-sdk*) cp -r "$T/rocm.new" "$T/rocm";; esac'
  stub curl '[ ! -f "$T/offline" ] || exit 22; while [ $# -gt 0 ]; do [ "$1" = -o ] && echo file > "$2"; shift; done'
  stub powershell.exe 'cat "$T/windows.txt"'
  stub sha256sum 'case " $* " in *" -c "*) [ ! -f "$T/damaged" ];; *) exec "$REAL_SHA" "$@";; esac'
  stub python3 'case "$*" in *update.py*) code=$(cat "$T/update" 2>/dev/null); rm -f "$T/update"; exit "${code:-0}";; "-c "*) [ ! -f "$T/oldpython" ];; "-m venv "*) rm -f "$T/nopip"; mkdir -p "$3/bin"; cp "$T/bin/venv-python" "$3/bin/python";; esac'
  local p; for p in python3.12 python3.13 python3.14; do stub "$p" 'exit 1'; done
  stub venv-python 'case "$*" in
    "- "*) exec "$REAL_PY" "$@";;
    *"doctor --backend amd"*) cat "$T/doctor.json"; grep -q "\"ok\": true}\$" "$T/doctor.json";;
    *"pip --version"*) [ ! -f "$T/nopip" ];;
    *"pip install"*) echo "  env: targets=${HCC_AMDGPU_TARGET:-} hip=${CUPY_INSTALL_USE_HIP:-}" >> "$T/log"; [ ! -f "$T/pipfails" ];;
    *arhtmodelviewer.tables*) [ ! -f "$T/tablesfail" ];;
    *serve*) echo "  env: card=$HIP_VISIBLE_DEVICES dxg=${HSA_ENABLE_DXG_DETECTION:-} $GPUWM_BACKEND $ARHTMODELVIEWER_BACKEND" >> "$T/log";;
  esac'
}
stub() { printf '#!/usr/bin/env bash\necho "%s $*" >> "$T/log"\n%s\n' "$1" "${2:-}" > "$T/bin/$1"; chmod +x "$T/bin/$1"; }
rocm() {
  mkdir -p "$T/rocm/bin" "$T/rocm/lib" "$T/rocm/.info"; echo "$1" > "$T/rocm/.info/version"
  printf '#!/usr/bin/env bash\ncat "$T/rocminfo.txt"\n' > "$T/rocm/bin/rocminfo"; cp "$T/rocm/bin/rocminfo" "$T/rocm/bin/hipcc"; chmod +x "$T/rocm/bin/"*
}
no_rocm() { mv "$T/rocm" "$T/rocm.new"; rm -f "$T/rocm.new/lib/librocdxg.so"; }
doctor() {  # the names of the checks that fail, and their error
  "$REAL_PY" - "$1" "${2:-}" > "$T/doctor.json" <<'P'
import json, sys
bad = [b for b in sys.argv[1].split(",") if b]
names = ["backend", "device", "kernel/warp grouping", "FFT", "streams/events/pinned memory", "telemetry"]
error = sys.argv[2] or "refused"
print(json.dumps({"rocm_version": "7.2.4", "gfx_target": "gfx1100", "kernel_smoke": "kernel/warp grouping" not in bad,
                  "checks": [{"name": n, "ok": n not in bad, "error": error} for n in names], "ok": not bad}))
P
}
run() {
  : > "$T/log"
  OUT="$(env -u SUDO_USER -u XDG_DATA_HOME HOME="$T/home" PATH="$T/bin:/usr/bin:/bin" ROCM_PATH="$T/rocm" ATMOSWRF_SYSROOT="$T/sys" \
    bash "$T/$APP/Atmos-WRF-AMD.sh" "$@" 2>&1 </dev/null)"; CODE=$?
}
t() { NAME="$1"; }
ok() { if "${@:2}"; then passed=$((passed + 1)); else failed=$((failed + 1)); printf 'FAIL %s: %s\n--- output (exit %s)\n%s\n--- calls\n%s\n' "$NAME" "$1" "$CODE" "$OUT" "$(cat "$T/log")"; fi; }
says() { grep -qF -- "$1" <<<"$OUT"; }
did() { grep -qF -- "$1" "$T/log"; }
not() { ! "$@"; }
code() { [ "$CODE" -eq "$1" ]; }

t "first start on Linux"; pc linux; run
ok "exits well" code 0
ok "builds CuPy for the card" did "targets=gfx1100 hip=1"
ok "pins CuPy" did "cupy==14.2.0"
ok "leaves the processor's compiler out" not grep -q ziglang "$T/app/runtime/amd-requirements.txt"
ok "takes ArWen's version from the project" grep -qx "$(tr -d '\r' < "$REPO/requirements-cpu.txt" | grep '^gpuwm==')" "$T/app/runtime/amd-requirements.txt"
ok "starts on the AMD card" did "card=0 dxg= amd cuda"
ok "starts the viewer" did "serve 8830 --no-browser --backend cuda"
ok "needs no password" not did "sudo"
run 8841 --lan
ok "second start installs nothing" not did "pip install"
ok "second start does not test again" not did "doctor"
ok "passes the port and --lan on" did "serve 8841 --no-browser --backend cuda --lan"
run --check; ok "--check tests again" did "doctor"
run --setup; ok "--setup does not start" not did "serve"
rm -rf "$T/app2"; cp -R "$T/app" "$T/app2"; rm "$T/app2/runtime"; mv "$T/app" "$T/old"; mv "$T/app2" "$T/app"; run
ok "a new version reuses the setup" not did "pip install"
echo "# changed" >> "$T/app/constraints.txt"; run
ok "changed packages are installed" did "amd-requirements.txt"
ok "without building CuPy again" not did "cupy==14.2.0"
ok "and the card is tested again" did "doctor"
echo 7.2.1 > "$T/rocm/.info/version"; run; ok "another ROCm builds CuPy again" did "cupy==14.2.0"

t "interrupted setup"; pc linux; : > "$T/pipfails"; run
ok "stops" not code 0; ok "does not start" not did "serve"
ok "names the step" says "Stopped during: CuPy 14.2.0"; ok "says what to do" says "run the same command again"
rm "$T/pipfails"; run; ok "goes on next time" did "serve"

t "ROCm 7.0"; pc linux; echo 7.0.2-38 > "$T/rocm/.info/version"; run
ok "uses the ready-made CuPy" did "cupy-rocm-7-0==14.2.0"

t "two cards and a processor's graphics"; pc linux
{ cpu; agent 2 gfx1036 "AMD Radeon Graphics" 48000 APU; agent 3 gfx1101 "AMD Radeon RX 7800 XT" 16368; agent 4 gfx1100 "AMD Radeon RX 7900 XTX" 24560; } > "$T/rocminfo.txt"
run; ok "takes the biggest separate card" did "card=2 "; ok "builds for all" did "targets=gfx1036,gfx1100,gfx1101"
run --card 1; ok "--card chooses" did "card=1 "; ok "without a new build" not did "pip install"; ok "and tests that card" did "doctor"
run --card 7; ok "refuses a card that is not there" says "there is no card 7"; ok "and stops" code 1

t "only a processor's graphics"; pc linux; { cpu; agent 2 gfx1151 "AMD Radeon 8060S" 64000 APU; } > "$T/rocminfo.txt"
run; ok "uses it" did "card=0 "; ok "says so" says "part of the processor"

t "ROCm sees no card"; pc wsl; cpu > "$T/rocminfo.txt"; run
ok "stops" code 1; ok "says why" says "ROCm does not see the card from WSL2"; ok "installs nothing" not did "pip install"

t "WSL2 without ROCm"; pc wsl; no_rocm; run
ok "does not install unasked" code 1; ok "says how" says "--yes"; ok "no sudo" not did "sudo"
run --yes; ok "exits well" code 0; ok "installs ROCm" did "apt-get install -y rocm-hip-sdk"
ok "installs the bridge" did "dpkg -i"; ok "turns the bridge on" did "dxg=1"
t "damaged bridge download"; pc wsl; rm "$T/rocm/lib/librocdxg.so"; : > "$T/damaged"; run --yes
ok "is not installed" not did "dpkg -i"; ok "says so" says "damaged"

t "WSL2 on an NVIDIA PC"; pc wsl; no_rocm; echo "NVIDIA GeForce RTX 4070 Ti" > "$T/windows.txt"; run --yes
ok "stops before installing" not did "apt-get"; ok "names the card" says "RTX 4070 Ti"

t "Linux without an AMD card"; pc linux; echo 0x10de > "$T/sys/sys/class/drm/card0/device/vendor"; run --yes
ok "stops" says "no AMD graphics card"; ok "installs nothing" not did "apt-get"
t "no compute driver"; pc linux; rm "$T/sys/dev/kfd"; run; ok "says so" says "/dev/kfd is missing"
t "another Linux without ROCm"; pc linux; no_rocm; printf 'ID=fedora\nVERSION_ID=43\n' > "$T/sys/etc/os-release"; run --yes
ok "says which it can do" says "only on Ubuntu 24.04"; ok "installs nothing" not did "sudo"
t "ROCm 6"; pc linux; echo 6.4.3 > "$T/rocm/.info/version"; run; ok "is refused" says "needs ROCm 7"
t "old Python"; pc linux; : > "$T/oldpython"; run; ok "is refused" says "Python 3.12 to 3.14"
t "missing Ubuntu packages"; pc linux; echo libeccodes-dev > "$T/missing"; run --yes
ok "installs only those" did "apt-get install -y libeccodes-dev"; ok "not ROCm" not did "rocm-hip-sdk"

t "card fails the test"; pc linux; doctor "FFT"; run
ok "does not start" not did "serve"; ok "stops" code 1; ok "names the check" says "FAILED: FFT"
doctor ""; run; ok "is tested again next time" did "serve"
t "no telemetry"; pc linux; doctor telemetry; run; ok "starts" did "serve"; ok "notes it" says "note: telemetry"
t "no pinned memory in WSL2"; pc wsl; doctor "telemetry,streams/events/pinned memory" "OutOfMemoryError: hipErrorOutOfMemory"; run; ok "starts" did "serve"
ok "warns" says "some physics options may fail"
t "wrong numbers from a stream in WSL2"; pc wsl; doctor "streams/events/pinned memory" "AssertionError: Arrays are not equal"; run
ok "does not start" not did "serve"
t "no pinned memory in Linux"; pc linux; doctor "streams/events/pinned memory"; run; ok "does not start" not did "serve"
t "test without a result"; pc linux; echo "Segmentation fault" > "$T/doctor.json"; run; ok "does not start" not did "serve"; ok "says so" says "without a result"

t "tables do not download"; pc linux; : > "$T/tablesfail"; run; ok "still starts" did "serve"
rm "$T/tablesfail"; run; ok "tries again" did "arhtmodelviewer.tables"
t "folder set up in Windows"; pc linux; mkdir -p "$T/app/runtime/venv/Scripts"; run; ok "is refused" says "set up in Windows"
t "no internet"; pc wsl; no_rocm; : > "$T/offline"; run --yes
ok "stops" not code 0; ok "says what to do" says "Check your internet connection"; ok "names the step" says "Stopped during: System packages"
t "package install fails"; pc wsl; no_rocm; : > "$T/aptfails"; run --yes; ok "says what to do" says "run the same command again"
t "ROCm install cut off"; pc linux; mkdir -p "$T/sys/etc/apt/sources.list.d"; cp -R "$T/rocm" "$T/rocm.new"
echo "deb https://repo.radeon.com/rocm/apt/7.2.4 noble main" > "$T/sys/etc/apt/sources.list.d/rocm.list"
run; ok "a finished one is left alone" not did "apt-get"
echo roctracer-dev > "$T/missing"; run --yes; ok "is finished next time" did "apt-get install -y rocm-hip-sdk"
t "power cut during the ROCm install"; pc wsl; no_rocm; : > "$T/cutoff"; run --yes; ok "is repaired" did "serve"
t "own ROCm on another Ubuntu"; pc linux; printf 'ID=ubuntu\nVERSION_ID="22.04"\n' > "$T/sys/etc/os-release"; mkdir -p "$T/sys/etc/apt/sources.list.d"
echo "deb https://repo.radeon.com/rocm/apt/7.2.4 jammy main" > "$T/sys/etc/apt/sources.list.d/rocm.list"; echo roctracer-dev > "$T/missing"
run; ok "is used" did "serve"
t "environment without packages"; pc linux; run; : > "$T/nopip"; run
ok "is made again" did "python3 -m venv"; ok "and filled again" did "cupy==14.2.0"; ok "and starts" did "serve"
t "no right to use the card"; pc linux; chmod 000 "$T/sys/dev/kfd"; run --yes
ok "adds the groups" did "usermod -a -G render,video"; ok "asks for a restart" says "restart the PC"; ok "does not go on" not did "pip install"
t "two setups at once"; pc linux; run; exec 8>"$T/app/runtime/amd-setup.lock"; flock 8; run; exec 8>&-
ok "the second one stops" says "another Atmos-WRF setup is running"
t "NVIDIA card and Ryzen graphics in WSL2"; pc wsl; no_rocm; printf 'NVIDIA GeForce RTX 4070\nAMD Radeon(TM) Graphics\n' > "$T/windows.txt"
run --yes; ok "installs nothing unasked" not did "apt-get"; ok "names both" says "RTX 4070"; ok "does not suggest --yes" not says "or add --yes"
t "spaces in the folder"; pc linux; mv "$T/app" "$T/my app"; APP="my app"; run; APP=app
ok "starts" did "serve"
t "a newer version"; pc linux; echo 10 > "$T/update"; run 8841 --lan
ok "starts again on it" test "$(grep -c update.py "$T/log")" -eq 2; ok "with the same options" did "serve 8841 --no-browser --backend cuda --lan"
ok "asks about the port in use" did "update.py --port 8841"
t "half updated"; pc linux; echo 20 > "$T/update"; run; ok "stops" code 1; ok "does not start" not did "serve"
t "the updater is killed halfway"; pc linux; echo 137 > "$T/update"; mkdir "$T/app/.update"; : > "$T/app/.update/journal.txt"; run
ok "does not start on half a version" not did "serve"; ok "says so" says "the last update was cut off"
t "a folder is missing after a power cut"; pc linux; rm -r "$T/app/arhtmodelviewer"; run
ok "lets the updater repair it first" did "update.py"; ok "then says to unpack" says "unpack the whole zip"
t "the updater breaks"; pc linux; echo 1 > "$T/update"; run; ok "starts anyway" did "serve"
t "wrong option"; pc linux; run --crad 1; ok "is refused" says "unknown option"
run --help; ok "help lists --card" says "--card N"; ok "help shows no code" not says "pipefail"

echo "amd launcher: $passed passed, $failed failed"; [ "$failed" -eq 0 ]
