# Atmos-WRF: updates this folder to the newest GitHub release when the app starts (called by the launchers).
#
# Only what a release ships is replaced: saved runs, setups, config, imported soundings, ERA5 files and the runtime
# stay.  The replaced version is kept in .update\previous until the next update.  Offline, or on any error, the
# version that is here starts as usual.
# Not used in a git checkout, with ARHTMODELVIEWER_NO_UPDATE=1, or while the app is running.
#
# Exit code: 0 start the app; 10 the files changed, start the launcher again; 20 the folder is half updated.
param([string]$Project = $PSScriptRoot, [string]$Url = 'https://github.com/HoneycuttWX/SUSWRF', [int]$Port = 8830)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Project = (Resolve-Path -LiteralPath $Project).Path.TrimEnd('\')
$work = Join-Path $Project '.update'
$new = Join-Path $work 'new'
$previous = Join-Path $work 'previous'
$journal = Join-Path $work 'journal.txt'                     # there only while files are being swapped
$keep = 'output', 'runtime', 'setups', 'config', '.update', '.git'

# the version of an unpacked folder: CHANGELOG.md's first heading
function FolderVersion($p) {
    $line = Get-Content -LiteralPath (Join-Path $p 'CHANGELOG.md') -TotalCount 1
    if ($line -notmatch '^# (\d+(\.\d+){1,3})\b') { throw "no version at the top of $p\CHANGELOG.md" }
    return $Matches[1]
}
# 3.6 and 3.6.0 are the same version ([version] alone puts 3.6 below 3.6.0)
function AsNumber($v) { return [version]((($v.Split('.') + '0', '0', '0')[0..3]) -join '.') }

function Exists($p) { return (Test-Path -LiteralPath $p) }
function RemoveTree($p) { if (Exists $p) { Remove-Item -LiteralPath $p -Recurse -Force } }
# a rename, so all or nothing: Move-Item copies file by file when something in the folder is open
function Rename($from, $to) {
    [IO.Directory]::CreateDirectory((Split-Path $to -Parent)) | Out-Null
    [IO.Directory]::Move($from, $to)
}

# what the release replaces: each top-level item, but in data and era5-input only the items it ships
function ShippedItems {
    $dirs = @(); $files = @()
    foreach ($i in Get-ChildItem -LiteralPath $new -Force) {
        if ($i.Name -in $keep) { continue }
        if ($i.Name -in 'data', 'era5-input') {
            foreach ($c in Get-ChildItem -LiteralPath $i.FullName -Force) {
                if ("$($i.Name)\$($c.Name)" -ne 'data\imported') { $dirs += "$($i.Name)\$($c.Name)" }
            }
        } elseif ($i.PSIsContainer) { $dirs += $i.Name } else { $files += $i.Name }
    }
    return $dirs + $files                                    # the launchers last
}

function SwapIn($item) {
    $live = Join-Path $Project $item; $from = Join-Path $new $item; $old = Join-Path $previous $item
    if (Test-Path -LiteralPath $live -PathType Leaf) {
        # in one step: an interruption never leaves the folder without its launcher
        [IO.Directory]::CreateDirectory((Split-Path $old -Parent)) | Out-Null
        [IO.File]::Replace($from, $live, $old)
        return
    }
    if (Exists $live) { Rename $live $old }
    Rename $from $live
}

# puts the journal's items back.  Safe to repeat: each item's place says what is left to do
function Undo {
    $items = @(Get-Content -LiteralPath $journal -Encoding UTF8)
    [array]::Reverse($items)
    foreach ($item in $items) {
        $live = Join-Path $Project $item; $from = Join-Path $new $item; $old = Join-Path $previous $item
        if (Test-Path -LiteralPath $old -PathType Leaf) {
            if (Exists $live) { [IO.File]::Replace($old, $live, $from) } else { Rename $old $live }
        } elseif (Exists $old) {
            if (Exists $live) { Rename $live $from }
            Rename $old $live
        } elseif ((Exists $live) -and -not (Exists $from)) {
            Rename $live $from                               # the release added it
        }
    }
    Remove-Item -LiteralPath $journal
}

function UndoOrStop {
    try { Undo } catch {
        Write-Host "The last update could not be undone: $($_.Exception.GetBaseException().Message)"
        Write-Host 'Close every program that uses this folder (or restart the PC), then start the app again.'
        exit 20
    }
}

function Request($u, $timeout) {
    $r = [Net.WebRequest]::Create($u)
    $r.UserAgent = 'Atmos-WRF'
    $r.Timeout = $timeout
    $r.ReadWriteTimeout = 20000
    return $r
}

# the newest release's version: releases/latest redirects to its tag (no request limit, unlike the API)
function LatestRelease {
    $r = Request "$Url/releases/latest" 4000
    $r.AllowAutoRedirect = $false
    $a = $r.GetResponse()
    try { $to = [string]$a.Headers['Location'] } finally { $a.Close() }
    if ($to -match '/releases/tag/(v?(\d+(\.\d+){1,3}))$') { return @{ Tag = $Matches[1]; Version = $Matches[2] } }
    return $null                                             # no release yet, or not a version's tag
}

function Download($u, $path) {
    $a = (Request $u 20000).GetResponse()
    try {
        $in = $a.GetResponseStream()
        $out = [IO.File]::Create($path)
        try { $in.CopyTo($out) } finally { $out.Close() }
        if ($a.ContentLength -ge 0 -and (Get-Item -LiteralPath $path).Length -ne $a.ContentLength) { throw 'the download was cut off' }
    } finally { $a.Close() }
}

$lock = $null
try {
    if ((Exists (Join-Path $Project '.git'))) { exit 0 }
    if (Exists $work) {
        try { $lock = [IO.File]::Open((Join-Path $work 'lock'), 'OpenOrCreate', 'ReadWrite', 'None') } catch {
            Write-Host 'Another window is updating this folder: start the app again when it is done.'
            exit 20
        }
        if (Exists $journal) {
            Write-Host 'The last update was interrupted: putting the previous version back...'
            UndoOrStop
            exit 10
        }
    }
    if ($env:ARHTMODELVIEWER_NO_UPDATE -eq '1') { exit 0 }
    if ([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port -contains $Port) { exit 0 }

    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
    $here = FolderVersion $Project
    $latest = LatestRelease
    if (-not $latest -or (AsNumber $latest.Version) -le (AsNumber $here)) { exit 0 }

    Write-Host "Updating SUS-WRF $here to $($latest.Version) (about 60 MB)..."
    [IO.Directory]::CreateDirectory($work) | Out-Null
    if (-not $lock) { $lock = [IO.File]::Open((Join-Path $work 'lock'), 'OpenOrCreate', 'ReadWrite', 'None') }
    $zip = Join-Path $work 'release.zip'; $x = Join-Path $work 'x'
    RemoveTree $x; RemoveTree $new
    Download "$Url/archive/refs/tags/$($latest.Tag).zip" $zip
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    [IO.Compression.ZipFile]::ExtractToDirectory($zip, $x)
    Remove-Item -LiteralPath $zip
    Rename @(Get-ChildItem -LiteralPath $x -Force)[0].FullName $new
    RemoveTree $x
    foreach ($f in 'Atmos-WRF.cmd', 'arhtmodelviewer\__init__.py') { if (-not (Exists (Join-Path $new $f))) { throw "the release has no $f" } }
    $got = FolderVersion $new
    if ((AsNumber $got) -ne (AsNumber $latest.Version)) { throw "release $($latest.Tag) holds version $got" }

    RemoveTree $previous
    $items = @(ShippedItems)
    [IO.File]::WriteAllLines("$journal.part", [string[]]$items)
    [IO.File]::Move("$journal.part", $journal)
    foreach ($item in $items) { SwapIn $item }
    Remove-Item -LiteralPath $journal                        # from here on the update is done
    Write-Host "Updated to $($latest.Version)."
    try { RemoveTree $new } catch { }
    exit 10
} catch {
    Write-Host "No update this time: $($_.Exception.GetBaseException().Message)"
    if (Exists $journal) { UndoOrStop }                      # not 10: that would try again, and download again, for ever
    exit 0
} finally {
    if ($lock) { $lock.Close() }
}
