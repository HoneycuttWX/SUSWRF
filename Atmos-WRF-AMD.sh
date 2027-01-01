#!/usr/bin/env bash
# Atmos-WRF on an AMD graphics card, on Linux or in WSL2 (docs/AMD.md).  EXPERIMENTAL.
#
#   bash Atmos-WRF-AMD.sh [options] [port] [--lan]
#
#   --card N   use card N of the list it prints (else the separate card with the most memory)
#   --check    test the card again before starting
#   --setup    set up and test, but do not start
#   --yes      do not ask before installing system packages (sudo may still ask for your password).
#              A PC that also has an NVIDIA card is still asked once.
#
# The first start sets everything up; later starts skip what is done.  Each step leaves a stamp of what it was done
# for, so an interrupted setup goes on where it stopped, and only what changed is done again.
# A newer release on GitHub is installed first (update.py).  ARHTMODELVIEWER_NO_UPDATE=1 switches that off.
# Python packages and tables go to ~/.local/share/atmos-wrf-amd, shared by every version, and this folder's
# "runtime" links there.
set -euo pipefail
# The webgpu test branch stays as it is: a release would put the WebGL2-only version over it.
export ARHTMODELVIEWER_NO_UPDATE=1

ROCM_VERSION=7.2.4        # the version ArWen's authors ran on an AMD card
CUPY_VERSION=14.2.0       # ArWen's AMD code does not work with 14.3
DXG_VERSION=1.2.0         # AMD's WSL2 bridge for ROCm 7.2
DXG_SHA256=3ed9526719290cd8f590150dad8ea0f234fa779bea6a4c9a8449d7ae6b8cfb6e
APT_BASE=(build-essential python3-venv python3-dev libeccodes-dev curl ca-certificates gpg)
APT_ROCM=(rocm-hip-sdk rocminfo roctracer-dev rocm-smi-lib)

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
SYS="${ATMOSWRF_SYSROOT:-}"          # tests/amd_launcher.sh puts a simulated PC here
SHARED="${XDG_DATA_HOME:-$HOME/.local/share}/atmos-wrf-amd"

say()  { printf '%s\n' "$*"; }
STEP="Checking this PC" STOPPED="" tmp=""
step() { STEP="$*"; printf '\n== %s\n' "$*"; }
finish() {  # on every exit: a command that failed gets a message too, not only its own error
  local code=$?
  [ -z "$tmp" ] || rm -rf "$tmp"
  [ "$code" -eq 0 ] || [ -n "$STOPPED" ] || printf '\nStopped during: %s\n%s\n%s\n' "$STEP" \
    "The error is above. Check your internet connection and free disk space, then run the same command again." \
    "It goes on from this step. If it stops here again, please report the text above." >&2
}
trap finish EXIT
stop() { STOPPED=1; printf '\nStopped: %s\n' "$1" >&2; shift; [ $# -eq 0 ] || printf '%s\n' "$@" >&2; exit 1; }

ARGS=("$@") CARD="" CHECK="" SETUP_ONLY="" YES="" PORT=8830 SERVE=()
while [ $# -gt 0 ]; do
  case "$1" in
    --card)    [[ "${2:-}" =~ ^[0-9]+$ ]] || stop "--card needs a number from the list, for example --card 0."
               CARD=$2; shift ;;
    --check)   CHECK=1 ;;
    --setup)   SETUP_ONLY=1 ;;
    --yes)     YES=1 ;;
    --lan)     SERVE+=(--lan) ;;
    -h|--help) sed -n '2,/^set /p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *)         [[ "$1" =~ ^[0-9]+$ ]] || stop "unknown option: $1 (see --help)"
               PORT=$1 ;;
  esac
  shift
done

ask() {     # ask "question": yes with --yes, no without a terminal
  [ -z "$YES" ] || return 0
  [ -t 0 ] || stop "this step needs your answer." "Run it in a terminal, or add --yes."
  local answer; read -r -p "$1 [y/N] " answer; [[ "$answer" =~ ^[Yy] ]]
}
as_root() { if [ "$(id -u)" = 0 ]; then "$@"; else sudo "$@"; fi; }
done_for() { [ -f "$RT/amd-$1.stamp" ] && [ "$(cat "$RT/amd-$1.stamp")" = "$2" ]; }
stamp()    { printf '%s\n' "$2" > "$RT/amd-$1.stamp"; }

# --- this PC -------------------------------------------------------------------------------------------------------
[ "$(uname -s)/$(uname -m)" = Linux/x86_64 ] || stop "this script is for 64-bit Linux and WSL2." \
  "On Windows itself, Atmos-WRF.cmd runs the model on the processor."
[ -z "${SUDO_USER:-}" ] || stop "start it without sudo. It asks for your password when it needs it."
unpacked() { [ -f "$HERE/$1" ] || stop "unpack the whole zip first, then run the script in that folder."; }
unpacked update.py
WSL=""
if grep -qi microsoft "$SYS/proc/sys/kernel/osrelease" 2>/dev/null; then WSL=1; fi
if [ -n "$WSL" ] && [[ "$HERE" == /mnt/[a-zA-Z]/* ]]; then
  stop "this folder is on the Windows drive, which is too slow for the model from WSL2." \
    "Unpack the zip in your Linux home folder instead, for example ~/Atmos-WRF."
fi
if [ -e "$HERE/runtime/venv/Scripts" ]; then
  stop "this folder was already set up in Windows." "Unpack the zip again in a new folder."
fi

# a newer release first: it may know more about this PC.  Without Python yet, or on any error, this version goes on
if command -v python3 >/dev/null; then
  updated=0; python3 "$HERE/update.py" --port "$PORT" || updated=$?
  if [ "$updated" -eq 10 ]; then STOPPED=1; exec bash "$HERE/Atmos-WRF-AMD.sh" ${ARGS[@]+"${ARGS[@]}"}; fi
  [ "$updated" -ne 20 ] || stop "the update is not finished (see above)."
fi
# there only while files are being swapped: never start on half of each version
[ ! -e "$HERE/.update/journal.txt" ] || stop "the last update was cut off. Run this again to put the previous version back." "That needs python3."
unpacked arhtmodelviewer/__init__.py        # (only now: an update that was cut off is put back first)

if [ -n "$WSL" ]; then
  [ -e "$SYS/dev/dxg" ] || stop "WSL2 does not see a graphics card." \
    "In PowerShell, run: wsl --update   then: wsl --shutdown   and check that this Ubuntu is WSL version 2: wsl -l -v"
  # Windows knows the card before ROCm is installed.  No answer (Windows programs turned off in WSL): go on.
  windows="$(powershell.exe -NoProfile -Command '(Get-CimInstance Win32_VideoController).Name' 2>/dev/null </dev/null | tr -d '\r' || true)"
  if [ -n "$windows" ] && ! grep -qiE 'AMD|Radeon' <<<"$windows"; then
    stop "Windows lists no AMD graphics card on this PC, only:" "$windows" \
      "With an NVIDIA card, use Atmos-WRF.cmd in Windows."
  fi
elif ! grep -qsi '^0x1002' "$SYS"/sys/class/drm/card*/device/vendor; then
  stop "no AMD graphics card found on this PC."
elif [ ! -e "$SYS/dev/kfd" ]; then
  stop "Linux sees the AMD card, but its compute driver is not running (/dev/kfd is missing)." \
    "Install AMD's driver (docs/AMD.md, \"Install ROCm\"), restart the PC and run this again."
fi

# --- system packages and ROCm --------------------------------------------------------------------------------------
export ROCM_PATH="${ROCM_PATH:-/opt/rocm}"
OS="$(. "$SYS/etc/os-release" 2>/dev/null; echo "${ID:-unknown} ${VERSION_ID:-}")"
apt_missing() {
  local p
  for p in "$@"; do [ "$(dpkg-query -W -f='${Status}' "$p" 2>/dev/null)" = "install ok installed" ] || echo "$p"; done
}

if [ -n "$WSL" ] && [ "$ROCM_PATH" != /opt/rocm ] && [ -z "$SYS" ]; then
  stop "in WSL2, ROCm has to be in /opt/rocm, not $ROCM_PATH." "Unset ROCM_PATH and run this again."
fi
need_rocm=""; [ -x "$ROCM_PATH/bin/rocminfo" ] && [ -x "$ROCM_PATH/bin/hipcc" ] || need_rocm=1
# this script's own ROCm install, cut off halfway: those two programs can be there without the libraries
if [ "$OS" = "ubuntu 24.04" ] && grep -qs "rocm/apt/$ROCM_VERSION " "$SYS/etc/apt/sources.list.d/rocm.list" && [ -n "$(apt_missing "${APT_ROCM[@]}")" ]; then need_rocm=1; fi
if [ -n "$need_rocm" ] && [ "$OS" != "ubuntu 24.04" ]; then
  stop "ROCm is not installed, and this script can install it only on Ubuntu 24.04 (this is $OS)." \
    "Install ROCm $ROCM_VERSION yourself (docs/AMD.md), or use Ubuntu 24.04."
fi
missing=()
if command -v dpkg-query >/dev/null; then mapfile -t missing < <(apt_missing "${APT_BASE[@]}"); fi
need_dxg=""; [ -z "$WSL" ] || [ -e "$ROCM_PATH/lib/librocdxg.so" ] || need_dxg=1

if [ -n "$need_rocm$need_dxg" ] || [ ${#missing[@]} -gt 0 ]; then
  step "System packages"
  if [ -n "$need_rocm" ] && grep -qi nvidia <<<"${windows:-}"; then
    say "This PC also has an NVIDIA card. Windows lists:"; say "$windows"
    say "Atmos-WRF.cmd in Windows runs on the NVIDIA card and is much better tested."
    say "Go on only if the AMD card is a separate card: the processor's own graphics seldom work in WSL2."
    [ -t 0 ] || stop "this needs your answer, also with --yes." "Run it in a terminal."
    YES="" ask "Set up the AMD card anyway?" || stop "nothing was installed."
  fi
  [ -z "$need_rocm" ] || say "ROCm $ROCM_VERSION from AMD (repo.radeon.com): a 6 GB download, 20 GB on disk"
  [ -z "$need_dxg" ] || say "AMD's WSL2 bridge, librocdxg $DXG_VERSION (github.com/ROCm/librocdxg)"
  [ ${#missing[@]} -eq 0 ] || say "From your Linux distribution: ${missing[*]}"
  ask "Install these? Linux asks for your password." || stop "nothing was installed."
  as_root dpkg --configure -a || true      # finishes an install that was cut off; apt refuses to work until then
  as_root apt-get update
  [ ${#missing[@]} -eq 0 ] || as_root apt-get install -y "${missing[@]}"
  tmp="$(mktemp -d)"
  if [ -n "$need_rocm" ]; then
    curl -fsSL https://repo.radeon.com/rocm/rocm.gpg.key -o "$tmp/key"
    gpg --batch --yes --dearmor -o "$tmp/rocm.gpg" "$tmp/key"
    echo "deb [arch=amd64 signed-by=/etc/apt/keyrings/rocm.gpg] https://repo.radeon.com/rocm/apt/$ROCM_VERSION noble main" > "$tmp/list"
    # AMD's own advice: its packages before Ubuntu's older ones of the same name
    printf 'Package: *\nPin: release o=repo.radeon.com\nPin-Priority: 600\n' > "$tmp/pin"
    as_root install -D -m 644 "$tmp/rocm.gpg" /etc/apt/keyrings/rocm.gpg
    as_root install -D -m 644 "$tmp/list" /etc/apt/sources.list.d/rocm.list
    as_root install -D -m 644 "$tmp/pin" /etc/apt/preferences.d/rocm-pin-600
    as_root apt-get update
    as_root apt-get install -y "${APT_ROCM[@]}"
  fi
  if [ -n "$need_dxg" ]; then
    deb="$tmp/rocdxg-roct_${DXG_VERSION}_amd64.deb"
    curl -fsSL "https://github.com/ROCm/librocdxg/releases/download/v$DXG_VERSION/${deb##*/}" -o "$deb"
    echo "$DXG_SHA256  $deb" | sha256sum -c --quiet - || stop "the librocdxg download is damaged. Run this again."
    as_root dpkg -i "$deb"
  fi
  rm -rf "$tmp"; tmp=""
fi

rocm="$(cat "$ROCM_PATH/.info/version" 2>/dev/null || true)"; rocm="${rocm%%-*}"
case "$rocm" in
  7.0|7.0.*|7.2|7.2.*) ;;
  7.*) say "Note: ROCm $rocm has not been tried with ArWen. $ROCM_VERSION has." ;;
  *) stop "ROCm ${rocm:-of an unknown version} in $ROCM_PATH does not fit. ArWen's AMD mode needs ROCm 7, best $ROCM_VERSION." ;;
esac
export ROCM_HOME="$ROCM_PATH" HIP_PATH="$ROCM_PATH" HIPCC="$ROCM_PATH/bin/hipcc"
export PATH="$ROCM_PATH/bin:$PATH" LD_LIBRARY_PATH="$ROCM_PATH/lib:${LD_LIBRARY_PATH:-}"
[ -z "$WSL" ] || export HSA_ENABLE_DXG_DETECTION=1

if [ -z "$WSL" ] && ! { [ -r "$SYS/dev/kfd" ] && [ -w "$SYS/dev/kfd" ]; }; then
  ask "Your user may not use the card yet. Add it to the groups render and video?" || stop "the card cannot be used without that."
  as_root usermod -a -G render,video "$(id -un)"
  stop "one more thing: restart the PC (or log out and in again), then run this again." "Linux applies the new groups only then."
fi

# --- the card ------------------------------------------------------------------------------------------------------
# One line per GPU in ROCm's order, which HIP_VISIBLE_DEVICES counts in: gfx name | APU or card | MB | name
gpus() {
  awk '
    function out() { if (gpu) printf "%s|%s|%d|%s\n", gfx, apu ? "APU" : "card", kb / 1024, name }
    { sub(/[ \t\r]+$/, "") }
    /^Agent [0-9]+/                    { out(); gfx = name = ""; gpu = apu = kb = 0 }
    /^  Name:/                         { sub(/^  Name: */, ""); gfx = $0 }
    /^  Marketing Name:/               { sub(/^  Marketing Name: */, ""); name = $0 }
    /^  Device Type: *GPU/             { gpu = 1 }
    /^  Memory Properties:.*APU/       { apu = 1 }
    /^      Size: *[0-9]+/ && $2+0 > kb { kb = $2 + 0 }
    END { out() }'
}
info="$("$ROCM_PATH/bin/rocminfo" 2>&1)" || true
mapfile -t cards < <(gpus <<<"$info")
if [ ${#cards[@]} -eq 0 ]; then
  tail -n 5 <<<"$info"
  if [ -n "$WSL" ]; then
    stop "ROCm does not see the card from WSL2." \
      "Check that the card is on AMD's WSL list (docs/AMD.md): not every Radeon is." \
      "Install the newest AMD Adrenalin driver in Windows, then run in PowerShell: wsl --shutdown   and try again."
  fi
  stop "ROCm does not see the card. Check that it is on AMD's ROCm list (docs/AMD.md), and restart the PC after installing ROCm."
fi
if [ -z "$CARD" ]; then
  best=-1
  for i in "${!cards[@]}"; do
    IFS='|' read -r _ kind mb _ <<<"${cards[$i]}"
    [ "$kind" = APU ] || mb=$((mb + 100000000))       # a separate card before the processor's own graphics
    if [ "$mb" -gt "$best" ]; then best=$mb CARD=$i; fi
  done
fi
[ "$CARD" -lt ${#cards[@]} ] || stop "there is no card $CARD. ROCm lists ${#cards[@]}, counted from 0."
step "Graphics card"
targets=""
for i in "${!cards[@]}"; do
  IFS='|' read -r gfx kind mb name <<<"${cards[$i]}"
  [ "$i" -eq "$CARD" ] && mark="->" || mark="  "
  say "$mark $i: ${name:-AMD graphics} ($gfx, $((mb / 1024)) GB$([ "$kind" = APU ] && echo ", part of the processor" || true))"
  targets+="$gfx"$'\n'
done
[ ${#cards[@]} -eq 1 ] || say "To use another one, add --card and its number."
targets="$(sort -u <<<"$targets" | sed '/^$/d' | paste -sd, -)"     # CuPy for every card, so --card needs no new build
export HIP_VISIBLE_DEVICES="$CARD"
IFS='|' read -r gfx _ _ card_name <<<"${cards[$CARD]}"

# --- Python packages -----------------------------------------------------------------------------------------------
if [ ! -e "$HERE/runtime" ]; then mkdir -p "$SHARED"; ln -sfn "$SHARED" "$HERE/runtime"; fi
RT="$(cd "$HERE/runtime" && pwd -P)"
exec 9>"$RT/amd-setup.lock"
flock -n 9 || stop "another Atmos-WRF setup is running."

VENV="$RT/venv-amd"; PY="$VENV/bin/python"
unset PYTHONPATH PYTHONHOME; export PYTHONNOUSERSITE=1 PIP_DISABLE_PIP_VERSION_CHECK=1
# pip, not just Python: an environment cut off halfway, or left behind by a Linux upgrade's newer Python, has none
if ! "$PY" -m pip --version >/dev/null 2>&1; then
  base=""
  for p in python3 python3.13 python3.12 python3.14; do
    if command -v "$p" >/dev/null && "$p" -c 'import sys; sys.exit(not (3, 12) <= sys.version_info[:2] <= (3, 14))' 2>/dev/null; then base=$p; break; fi
  done
  [ -n "$base" ] || stop "the model needs Python 3.12 to 3.14, and this Linux has none. Ubuntu 24.04 comes with 3.12."
  step "Python environment"
  rm -rf "$VENV" "$RT"/amd-*.stamp
  "$base" -m venv "$VENV" || stop "Python could not make its environment. Install your distribution's python3-venv package."
fi

want="cupy $CUPY_VERSION, rocm $rocm, $targets"
if ! done_for cupy "$want"; then
  rm -f "$RT/amd-cupy.stamp" "$RT/amd-card.stamp"
  "$PY" -m pip uninstall -y -q cupy cupy-rocm-7-0 >/dev/null 2>&1 || true
  if [[ "$rocm" == 7.0* ]]; then
    step "CuPy $CUPY_VERSION for ROCm 7.0"
    "$PY" -m pip install -c "$HERE/constraints.txt" "cupy-rocm-7-0==$CUPY_VERSION"
  else
    step "CuPy $CUPY_VERSION, built for ROCm $rocm and $targets (this can take a long time)"
    gb=$(awk '/^MemTotal/ {print int($2 / 1048576)}' /proc/meminfo); jobs=$((gb / 3)); cores=$(nproc)
    [ "$jobs" -le "$cores" ] || jobs=$cores
    [ "$jobs" -ge 1 ] || jobs=1
    # not from pip's cache: a build for another ROCm or card would look the same to it
    CUPY_INSTALL_USE_HIP=1 HCC_AMDGPU_TARGET="$targets" CUPY_NUM_BUILD_JOBS="${CUPY_NUM_BUILD_JOBS:-$jobs}" \
      CUPY_NUM_NVCC_THREADS=1 "$PY" -m pip install --no-cache-dir --no-binary=cupy -c "$HERE/constraints.txt" "cupy==$CUPY_VERSION"
  fi
  stamp cupy "$want"
fi

# the same packages as the processor version, without the compiler that only it uses
wanted="$(tr -d '\r' < "$HERE/requirements-cpu.txt" | grep -vE '^ *(#|$|ziglang)')"
packages="$({ echo "$wanted"; cat "$HERE/constraints.txt"; } | sha256sum | cut -c1-64)"
if ! done_for packages "$packages"; then
  step "ArWen and its packages"
  rm -f "$RT/amd-packages.stamp" "$RT/amd-card.stamp"
  printf '%s\n' "$wanted" > "$RT/amd-requirements.txt"
  "$PY" -m pip install -r "$RT/amd-requirements.txt" -c "$HERE/constraints.txt"
  stamp packages "$packages"
fi

# --- ArWen's test of the card --------------------------------------------------------------------------------------
export GPUWM_BACKEND=amd ARHTMODELVIEWER_BACKEND=cuda PYTHONUTF8=1     # "cuda": the GPU, through the installed CuPy
export CUPY_CACHE_DIR="$RT/cache/cupy"
cd "$HERE"
tested="$want, $packages, card $CARD $gfx"
if [ -n "$CHECK" ] || ! done_for card "$tested"; then
  step "Testing the card (the first time compiles for a while)"
  rm -f "$RT/amd-card.stamp"
  "$PY" -m gpuwm.cli doctor --backend amd --json > "$RT/amd-test.json" 2> "$RT/amd-test.log" || true
  # ArWen calls the whole test failed when it cannot read the card's temperature and load, which the model does not
  # need.  WSL2 may refuse pinned memory, a known limit there; that refusal is let through, wrong results are not.
  "$PY" - "$RT/amd-test.json" "${WSL:-0}" <<'PYTHON' || stop "the card did not pass ArWen's test, so Atmos-WRF was not started." \
    "The details are in $RT/amd-test.json and amd-test.log. Please send both when you report it."
import json, re, sys
def optional(check):
    refused = re.search(r"MemoryError|out ?of ?memory|cannot allocate", str(check.get("error")), re.I)
    return check["name"] == "telemetry" or (
        sys.argv[2] == "1" and check["name"] == "streams/events/pinned memory" and bool(refused))
text = open(sys.argv[1], encoding="utf-8", errors="replace").read()
try:
    result = json.loads(text[text.index("{"):])
    checks = result["checks"]
except (ValueError, KeyError, TypeError):
    sys.exit("The test ended without a result.")
bad = pinned = False
for c in checks:
    if not c["ok"]:
        skip = optional(c)
        bad = bad or not skip
        pinned = pinned or (skip and c["name"] != "telemetry")
        print(f"{'  note' if skip else 'FAILED'}: {c['name']}: {str(c.get('error'))[:300]}")
if not result.get("kernel_smoke"):
    bad = True
print("The card failed the test." if bad else f"The card works: {result.get('gfx_target')}, ROCm {result.get('rocm_version')}.")
if pinned and not bad:
    print("WSL2 refused pinned memory, so some physics options may fail. If a run stops, try another physics suite.")
sys.exit(bad)
PYTHON
  stamp card "$tested"
fi

if ! done_for tables "$packages"; then
  step "Microphysics tables (about 800 MB)"
  if "$PY" -m arhtmodelviewer.tables; then stamp tables "$packages"
  else say "The tables did not all download. Atmos-WRF works without them, and the next start tries again."; fi
fi
exec 9>&-

if [ -n "$SETUP_ONLY" ]; then say ""; say "Setup finished. Start with: bash Atmos-WRF-AMD.sh"; exit 0; fi
step "Atmos-WRF on ${card_name:-the AMD card}"
say "Open http://localhost:$PORT in your browser$([ -n "$WSL" ] && echo " in Windows" || true). Its header should name the card and (ROCm)."
say "The first storm can wait a few minutes while ArWen compiles. Start with a small, coarse run."
exec "$PY" -m arhtmodelviewer serve "$PORT" --no-browser --backend cuda ${SERVE[@]+"${SERVE[@]}"}
