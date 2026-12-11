# Native-Messaging-Host fuer die Edge-Erweiterung "SEPA-Import fuer DATEV".
# Edge startet das Script pro Anfrage, es beendet sich danach wieder.
# Nur ASCII verwenden (Windows PowerShell 5.1 ohne BOM).
param(
    [string]$Root = (Split-Path $PSScriptRoot -Parent)
)
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$Claims = Join-Path $Root 'state\claims'   # eine Datei pro XML-Inhalt, verhindert Doppelimporte
$Diag = Join-Path $Root 'diagnose'
$LogFile = Join-Path $Root 'state\import.log'
$ChunkSize = 480000                        # Edge erlaubt hoechstens 1 MB pro Antwort
$Utf8 = New-Object System.Text.UTF8Encoding($false)

function Write-ImportLog([string]$Text) {
    [IO.File]::AppendAllText($LogFile, "$((Get-Date).ToString('yyyy-MM-dd HH:mm:ss')) $Text`r`n", $Utf8)
}

# Jahr aus dem Dateinamen (20261211-...), sonst aktuelles Jahr
function Get-ArchiveDir([string]$Name) {
    $year = if ($Name -match '^(20\d\d)(0[1-9]|1[0-2])[0-3]\d') { $Matches[1] } else { (Get-Date).Year }
    Join-Path $Archive "$year"
}

# Laeuft nach jedem Import. Fehler hier duerfen den Import nie stoeren.
function Invoke-Cleanup {
    try {
        # Protokoll: ab 1 MB loeschen, es wird neu angelegt
        if ((Test-Path -LiteralPath $LogFile) -and (Get-Item -LiteralPath $LogFile).Length -gt 1MB) {
            Remove-Item -LiteralPath $LogFile -Force
        }
        # Diagnosen: 30 Tage
        if (Test-Path -LiteralPath $Diag) {
            Get-ChildItem -LiteralPath $Diag -File -Filter 'diag-*.json' |
                Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-30) } | Remove-Item -Force
        }
        # Doppelimport-Sperren: claimDays Tage, unklare Faelle nie
        Get-ChildItem -LiteralPath $Claims -File -Filter '*.json' |
            Where-Object { $_.LastWriteTime -lt (Get-Date).AddDays(-$ClaimDays) } |
            Where-Object { ([IO.File]::ReadAllText($_.FullName) | ConvertFrom-Json).status -eq 'importiert' } |
            Remove-Item -Force
    } catch {
        try { Write-ImportLog "AUFRAEUMEN fehlgeschlagen: $($_.Exception.Message)" } catch {}
    }
}

function Read-Exact($Stream, [int]$Count) {
    $buf = New-Object byte[] $Count
    $pos = 0
    while ($pos -lt $Count) {
        $n = $Stream.Read($buf, $pos, $Count - $pos)
        if ($n -le 0) { throw 'Eingabe unvollstaendig' }
        $pos += $n
    }
    , $buf
}

function Resolve-Inbox([string]$Name) {
    if ([string]::IsNullOrEmpty($Name) -or $Name -ne [IO.Path]::GetFileName($Name) -or $Name -notmatch '\.xml$') { throw 'Ungueltiger Dateiname' }
    Join-Path $Inbox $Name
}

function Get-ClaimPath([string]$Hash) {
    if ($Hash -notmatch '^[0-9A-F]{64}$') { throw 'Ungueltiger Hash' }
    Join-Path $Claims "$Hash.json"
}

function Get-Sha([byte[]]$Bytes) {
    $sha = [Security.Cryptography.SHA256]::Create()
    ([BitConverter]::ToString($sha.ComputeHash($Bytes))) -replace '-', ''
}

function Get-Verified($Msg) {
    $path = Resolve-Inbox $Msg.name
    $bytes = [IO.File]::ReadAllBytes($path)
    if ((Get-Sha $bytes) -ne $Msg.hash) { throw 'Datei wurde zwischenzeitlich geaendert' }
    @{ Path = $path; Bytes = $bytes }
}

function Get-SepaInfo([byte[]]$Bytes) {
    $settings = New-Object System.Xml.XmlReaderSettings
    $settings.DtdProcessing = 'Prohibit'
    $settings.XmlResolver = $null
    $ms = New-Object IO.MemoryStream(, $Bytes)
    $reader = [System.Xml.XmlReader]::Create($ms, $settings)
    $x = New-Object System.Xml.XmlDocument
    $x.XmlResolver = $null
    try { $x.Load($reader) } finally { $reader.Dispose() }
    $ns = $x.DocumentElement.NamespaceURI
    if ($ns -notmatch 'pain\.008') { throw "Keine Lastschriftdatei (pain.008), sondern: $ns" }
    $inv = [Globalization.CultureInfo]::InvariantCulture
    $amounts = $x.SelectNodes("//*[local-name()='DrctDbtTxInf']/*[local-name()='InstdAmt']")
    $sum = [decimal]0
    foreach ($a in $amounts) { $sum += [decimal]::Parse($a.InnerText, $inv) }
    if ($amounts.Count -eq 0) { throw 'Keine Lastschriften enthalten' }
    $hdr = "//*[local-name()='GrpHdr']/*[local-name()='{0}']"
    $n = $x.SelectSingleNode(($hdr -f 'NbOfTxs'))
    if ($null -eq $n -or [int]$n.InnerText -ne $amounts.Count) { throw 'Anzahl im Dateikopf stimmt nicht' }
    $c = $x.SelectSingleNode(($hdr -f 'CtrlSum'))
    if ($null -ne $c -and [decimal]::Parse($c.InnerText, $inv) -ne $sum) { throw 'Summe im Dateikopf stimmt nicht' }
    @{ format = ($ns -split ':')[-1]; count = $amounts.Count; sum = $sum.ToString('0.00', $inv) }
}

function Get-FileList {
    $out = @()
    foreach ($f in @(Get-ChildItem -LiteralPath $Inbox -File | Where-Object { $_.Extension -eq '.xml' } | Sort-Object LastWriteTime)) {
        $r = @{ name = $f.Name; status = 'ready' }
        if (((Get-Date) - $f.LastWriteTime).TotalSeconds -lt 10) { continue }   # wird evtl. noch geschrieben
        try {
            $bytes = [IO.File]::ReadAllBytes($f.FullName)
            $r.hash = Get-Sha $bytes
            $info = Get-SepaInfo $bytes
            foreach ($k in $info.Keys) { $r[$k] = $info[$k] }
            $claim = Get-ClaimPath $r.hash
            if (Test-Path -LiteralPath $claim) {
                $r.status = 'blocked'
                $r.error = 'Bereits importiert oder Ergebnis unklar: ' + (([IO.File]::ReadAllText($claim) | ConvertFrom-Json).status)
            }
        } catch {
            $r.status = 'invalid'
            $r.error = $_.Exception.Message
        }
        $out += $r
    }
    , $out
}

function Set-Claim([string]$Hash, [string]$Name, [string]$Status, [IO.FileMode]$Mode) {
    $json = @{ name = $Name; status = $Status; time = (Get-Date).ToString('s') } | ConvertTo-Json -Compress
    $b = $Utf8.GetBytes($json)
    $fs = [IO.File]::Open((Get-ClaimPath $Hash), $Mode, 'Write', 'None')
    try { $fs.Write($b, 0, $b.Length) } finally { $fs.Dispose() }
}

function Invoke-Request($Msg) {
    switch ($Msg.cmd) {
        'config' { return @{ config = @{ inbox = $Inbox; beraterId = "$($config.beraterId)"; mandantId = "$($config.mandantId)" } } }
        'list' { return @{ files = (Get-FileList) } }
        'read' {
            $v = Get-Verified $Msg
            $off = [int]$Msg.offset
            $len = [Math]::Min($ChunkSize, $v.Bytes.Length - $off)
            return @{ data = [Convert]::ToBase64String($v.Bytes, $off, $len); next = $off + $len; total = $v.Bytes.Length }
        }
        'begin' {
            # CreateNew schlaegt fehl, wenn dieser Inhalt schon einmal dran war
            $null = Get-Verified $Msg
            Set-Claim $Msg.hash $Msg.name 'gestartet' ([IO.FileMode]::CreateNew)
            Write-ImportLog "START $($Msg.name) $($Msg.hash)"
            return @{}
        }
        'release' {
            # nur erlaubt, solange "Uebernehmen" nachweislich nicht geklickt wurde
            Remove-Item -LiteralPath (Get-ClaimPath $Msg.hash) -Force
            Write-ImportLog "ABBRUCH vor Uebernahme $($Msg.name): $($Msg.text)"
            return @{}
        }
        'unclear' {
            Set-Claim $Msg.hash $Msg.name 'unklar' ([IO.FileMode]::Create)
            Write-ImportLog "UNKLAR $($Msg.name): $($Msg.text)"
            return @{}
        }
        'archive' {
            $v = Get-Verified $Msg
            if (-not (Test-Path -LiteralPath (Get-ClaimPath $Msg.hash))) { throw 'Kein laufender Import zu dieser Datei' }
            $dir = Get-ArchiveDir $Msg.name
            $null = New-Item -ItemType Directory -Force $dir
            $target = Join-Path $dir $Msg.name
            if (Test-Path -LiteralPath $target) {
                $target = Join-Path $dir ('{0}_{1}.xml' -f [IO.Path]::GetFileNameWithoutExtension($Msg.name), (Get-Date -Format 'yyyyMMdd-HHmmssfff'))
            }
            [IO.File]::Move($v.Path, $target)
            Set-Claim $Msg.hash $Msg.name 'importiert' ([IO.FileMode]::Create)
            Write-ImportLog "OK $($Msg.name) -> $target | $($Msg.text)"
            Invoke-Cleanup
            return @{ target = $target }
        }
        'log' {
            Write-ImportLog "MELDUNG $(([string]$Msg.text) -replace '[\r\n]+', ' ')"
            return @{}
        }
        'diag' {
            $null = New-Item -ItemType Directory -Force $Diag
            $p = Join-Path $Diag ('diag-{0}.json' -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
            [IO.File]::WriteAllText($p, ($Msg.data | ConvertTo-Json -Depth 12), $Utf8)
            Invoke-Cleanup
            return @{ target = $p }
        }
        default { throw 'Unbekannter Befehl' }
    }
}

$stdin = [Console]::OpenStandardInput()
$stdout = [Console]::OpenStandardOutput()
try {
    $configFile = Join-Path $Root 'config.json'
    if (-not (Test-Path -LiteralPath $configFile)) { throw 'config.json fehlt, bitte setup.ps1 ausfuehren' }
    $config = [IO.File]::ReadAllText($configFile) | ConvertFrom-Json
    if (-not $config.inbox -or -not $config.beraterId -or -not $config.mandantId) { throw 'config.json ist unvollstaendig, bitte setup.ps1 ausfuehren' }
    $Inbox = $config.inbox
    $Archive = Join-Path $Inbox 'ARCHIVE'
    $ClaimDays = if ([int]$config.claimDays -gt 0) { [int]$config.claimDays } else { 365 }
    $null = New-Item -ItemType Directory -Force $Claims
    $len = [BitConverter]::ToInt32((Read-Exact $stdin 4), 0)
    if ($len -le 0 -or $len -gt 20MB) { throw 'Ungueltige Nachrichtenlaenge' }
    $msg = $Utf8.GetString((Read-Exact $stdin $len)) | ConvertFrom-Json
    $res = Invoke-Request $msg
    $res.ok = $true
} catch {
    $res = @{ ok = $false; error = $_.Exception.Message }
}
$payload = $Utf8.GetBytes(($res | ConvertTo-Json -Depth 6 -Compress))
$stdout.Write([BitConverter]::GetBytes([int]$payload.Length), 0, 4)
$stdout.Write($payload, 0, $payload.Length)
$stdout.Flush()
