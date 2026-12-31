# Display colour anchor discovery for Vincent Display.
#
# Emits ONE JSON object on stdout:
#   { ok, edids: [{ manufacturer, instance, name, hex }],
#     activeProfiles: [file names in Windows' priority order],
#     defaultProfile: 'first active profile file name' | null,
#     profiles: [{ fileName, path, modifiedMs, base64, active }] }
#
# EDID bytes come from the display Device Parameters registry key. ICC
# profiles are read from the system colour directory (and the per-user colour
# folder when present). The colour directory on OEM machines contains hundreds
# of unrelated factory profiles, so only profiles whose file name matches the
# EDID panel name, plus the profiles currently associated with the display,
# are returned (base64) to keep the IPC payload small.
#
# Read-only: this script never changes colour management or gamma.

$ErrorActionPreference = 'SilentlyContinue'

$result = [ordered]@{
    ok             = $true
    edids          = New-Object System.Collections.ArrayList
    activeProfiles = New-Object System.Collections.ArrayList
    defaultProfile = $null
    profiles       = New-Object System.Collections.ArrayList
    error          = $null
}

function Get-EdidName {
    param([byte[]]$Edid)
    foreach ($off in 54, 72, 90, 108) {
        if ($off + 18 -gt $Edid.Length) { continue }
        if ($Edid[$off] -eq 0 -and $Edid[$off + 1] -eq 0 -and ($Edid[$off + 3] -eq 0xFC -or $Edid[$off + 3] -eq 0xFE)) {
            $s = ''
            for ($i = $off + 5; $i -lt $off + 18; $i++) {
                $c = $Edid[$i]
                if ($c -eq 0x0A -or $c -eq 0) { break }
                if ($c -ge 0x20 -and $c -lt 0x7F) { $s += [char]$c }
            }
            $s = $s.Trim()
            if ($s) { return $s }
        }
    }
    return $null
}

# ---- Active profile association (current user) ---------------------------
try {
    $assocRoot = 'HKCU:\Software\Microsoft\Windows NT\CurrentVersion\ICM\ProfileAssociations\Display'
    Get-ChildItem -LiteralPath $assocRoot -Recurse -ErrorAction SilentlyContinue | ForEach-Object {
        $props = Get-ItemProperty -LiteralPath $_.PSPath -ErrorAction SilentlyContinue
        if ($props -and $props.ICMProfile) {
            $list = @($props.ICMProfile | Where-Object { $_ -and $_.Trim() -ne '' })
            foreach ($p in $list) { [void]$result.activeProfiles.Add([string]$p) }
        }
    }
    if ($result.activeProfiles.Count -gt 0) { $result.defaultProfile = [string]$result.activeProfiles[0] }
} catch {
    # Association is optional; EDID + name matching still work.
}

# ---- EDIDs + panel name tokens --------------------------------------------
$tokens = New-Object System.Collections.Generic.HashSet[string]
try {
    $displayRoot = 'HKLM:\SYSTEM\CurrentControlSet\Enum\DISPLAY'
    Get-ChildItem -LiteralPath $displayRoot -ErrorAction SilentlyContinue | ForEach-Object {
        $manufacturer = $_.PSChildName
        Get-ChildItem -LiteralPath $_.PSPath -ErrorAction SilentlyContinue | ForEach-Object {
            $instance = $_.PSChildName
            $dpPath = Join-Path $_.PSPath 'Device Parameters'
            $dp = Get-ItemProperty -LiteralPath $dpPath -ErrorAction SilentlyContinue
            if ($dp -and $dp.EDID -is [byte[]] -and $dp.EDID.Length -ge 128) {
                $name = Get-EdidName -Edid $dp.EDID
                $hex = -join ($dp.EDID | ForEach-Object { $_.ToString('x2') })
                [void]$result.edids.Add([ordered]@{
                    manufacturer = $manufacturer
                    instance     = $instance
                    name         = $name
                    hex          = $hex
                })
                if ($name) {
                    # Leading run before a space/dash, e.g. "ATNA60YV02-0" -> "ATNA60YV02".
                    $lead = ($name -split '[\s\-]')[0]
                    if ($lead -and $lead.Length -ge 5) { [void]$tokens.Add($lead.ToUpperInvariant()) }
                    $compact = ($name -replace '[\s\-]', '').ToUpperInvariant()
                    if ($compact.Length -ge 8) { [void]$tokens.Add($compact.Substring(0, 8)) }
                }
            }
        }
    }
} catch {
    $result.ok = $false
    $result.error = "EDID discovery failed: $($_.Exception.Message)"
}

# ---- ICC profiles (filtered) ----------------------------------------------
try {
    $dirs = New-Object System.Collections.ArrayList
    $systemColor = Join-Path $env:WINDIR 'System32\spool\drivers\color'
    if (Test-Path -LiteralPath $systemColor) { [void]$dirs.Add($systemColor) }
    $userColor = Join-Path $env:LOCALAPPDATA 'Microsoft\Windows\Color'
    if (Test-Path -LiteralPath $userColor) { [void]$dirs.Add($userColor) }

    $activeSet = New-Object System.Collections.Generic.HashSet[string]
    foreach ($a in $result.activeProfiles) { [void]$activeSet.Add([string]$a) }

    $candidates = New-Object System.Collections.ArrayList
    foreach ($dir in $dirs) {
        Get-ChildItem -LiteralPath $dir -Recurse -File -ErrorAction SilentlyContinue |
            Where-Object { $_.Extension -ieq '.icm' -or $_.Extension -ieq '.icc' } |
            ForEach-Object { [void]$candidates.Add($_) }
    }

    $included = 0
    $maxProfiles = 24
    $totalBytes = 0
    $maxTotalBytes = 6000000
    foreach ($f in $candidates) {
        if ($included -ge $maxProfiles -or $totalBytes -ge $maxTotalBytes) { break }
        $upper = $f.Name.ToUpperInvariant()
        $isActive = $activeSet.Contains($f.Name)
        $nameMatch = $false
        foreach ($t in $tokens) { if ($upper.Contains($t)) { $nameMatch = $true; break } }
        if (-not ($isActive -or $nameMatch)) { continue }
        try {
            if ($f.Length -gt 3000000) { continue }
            $bytes = [System.IO.File]::ReadAllBytes($f.FullName)
            if ($totalBytes + $bytes.Length -gt $maxTotalBytes) { continue }
            $b64 = [Convert]::ToBase64String($bytes)
            $modified = [DateTimeOffset]::new($f.LastWriteTimeUtc).ToUnixTimeMilliseconds()
            [void]$result.profiles.Add([ordered]@{
                fileName   = $f.Name
                path       = $f.FullName
                modifiedMs = $modified
                active     = $isActive
                nameMatch  = $nameMatch
                base64     = $b64
            })
            $totalBytes += $bytes.Length
            $included++
        } catch {
            # Skip an unreadable profile.
        }
    }
} catch {
    if (-not $result.error) { $result.error = "ICC discovery failed: $($_.Exception.Message)" }
}

Write-Output ($result | ConvertTo-Json -Depth 6 -Compress)
