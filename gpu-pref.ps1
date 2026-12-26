# Atmos-WRF: the browser on the dedicated GPU.  Chase mode and the 3-D view ask for the high-performance GPU
# (WebGL powerPreference), but Chrome and Edge on Windows draw on the GPU Windows gives the browser as a whole.
# On a PC with two GPUs (a laptop's built-in one and a dedicated one) this sets the default browser to
# High performance in Windows' own per-app setting (Settings, Display, Graphics: the same place, the same value),
# for this Windows user only.  Run by Atmos-WRF.cmd before the viewer opens; it never stops the launch.
#  - a single GPU: nothing done (nothing to choose);
#  - the browser left to Windows ("Let Windows decide", or never set): set to High performance;
#  - the browser set to Power saving by hand: left as it is, with a line saying so;
#  - already High performance: nothing done.
# Other settings in the same value (e.g. "Optimizations for windowed games") are kept.  A browser already open
# draws on the new GPU once it is restarted.
#
#   gpu-pref.ps1            set it (prints a line only when it changes something, or when left on Power saving)
#   gpu-pref.ps1 -DryRun    say what it finds and what it would do, change nothing
param([switch]$DryRun)
$ErrorActionPreference = 'Stop'
function Say($m) { [Console]::Error.WriteLine($m) }
try {
    # two or more real GPUs (not the basic display driver, remote desktop or virtual adapters)
    $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue |
        Where-Object { $_.Name -and $_.Name -notmatch 'Basic Display|Basic Render|Remote|Virtual|Hyper-V|Parsec|Mirage|DisplayLink|Citrix|Meta Virtual|Idd' } |
        ForEach-Object { $_.Name })
    if ($DryRun) { Say "GPUs: $($gpus -join '; ')" }
    if ($gpus.Count -lt 2) { if ($DryRun) { Say 'One GPU: nothing to do.' }; exit 0 }

    # the default browser (what the viewer opens in): its ProgId, then the program that ProgId runs
    $choice = Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\http\UserChoice' -ErrorAction SilentlyContinue
    $progId = if ($choice) { $choice.ProgId } else { $null }
    if (-not $progId) { if ($DryRun) { Say 'No default browser found.' }; exit 0 }
    $cmdKey = "Registry::HKEY_CLASSES_ROOT\$progId\shell\open\command"
    $cmd = (Get-ItemProperty -LiteralPath $cmdKey -ErrorAction SilentlyContinue).'(default)'
    if (-not $cmd) { if ($DryRun) { Say "Default browser $progId has no open command." }; exit 0 }
    $exe = if ($cmd -match '^\s*"([^"]+)"') { $Matches[1] } elseif ($cmd -match '^\s*(\S+?\.exe)') { $Matches[1] } else { $null }
    if (-not $exe -or -not (Test-Path -LiteralPath $exe)) { if ($DryRun) { Say "Browser program not found ($cmd)." }; exit 0 }
    $name = Split-Path -Leaf $exe
    if ($DryRun) { Say "Default browser: $progId -> $exe" }

    # Windows' per-app GPU preference: a string value named by the program's path, "GpuPreference=N;" among others
    # (0: let Windows decide, 1: power saving, 2: high performance)
    $key = 'HKCU:\Software\Microsoft\DirectX\UserGpuPreferences'
    $cur = $null
    if (Test-Path -LiteralPath $key) {
        $p = Get-ItemProperty -LiteralPath $key -ErrorAction SilentlyContinue
        if ($p -and ($p.PSObject.Properties.Name -contains $exe)) { $cur = [string]$p.$exe }
    }
    $pref = if ($cur -match 'GpuPreference=(\d+);?') { [int]$Matches[1] } else { 0 }
    if ($DryRun) { Say "Its GPU setting now: $(if ($cur) { $cur } else { '(none: Windows decides)' })" }
    if ($pref -eq 2) { if ($DryRun) { Say 'Already High performance: nothing to do.' }; exit 0 }
    if ($pref -eq 1) {
        Say "Note: $name is set to Power saving in Windows' Graphics settings, so chase mode draws on the built-in GPU. Set it to High performance there for the dedicated one."
        exit 0
    }
    $new = if (-not $cur) { 'GpuPreference=2;' }
           elseif ($cur -match 'GpuPreference=\d+;?') { $cur -replace 'GpuPreference=\d+;?', 'GpuPreference=2;' }
           else { $cur.TrimEnd(';') + ';GpuPreference=2;' }
    if ($new.StartsWith(';')) { $new = $new.TrimStart(';') }
    if ($DryRun) { Say "Would set it to: $new"; exit 0 }
    if (-not (Test-Path -LiteralPath $key)) { New-Item -Path $key -Force | Out-Null }
    New-ItemProperty -LiteralPath $key -Name $exe -Value $new -PropertyType String -Force | Out-Null
    Say "Set $name to use the high-performance GPU (Windows Graphics settings). If it is open, restart it for chase mode to use it."
} catch {
    if ($DryRun) { Say "Could not check the GPU setting: $($_.Exception.Message)" }
}
exit 0
