# Richtet den SEPA-Import ein (nur fuer den aktuellen Windows-Benutzer, ohne Admin-Rechte).
#   Einrichten:  .\setup.ps1
#   Ohne Fragen: .\setup.ps1 -Inbox C:\SEPA -BeraterId 1234567 -MandantId 12345
#   Entfernen:   .\setup.ps1 -Entfernen
# Nur ASCII verwenden (Windows PowerShell 5.1 ohne BOM).
param(
    [string]$Inbox,
    [string]$BeraterId,
    [string]$MandantId,
    [switch]$Entfernen
)
$ErrorActionPreference = 'Stop'
$name = 'local.datev_sepa_import'
$key = "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\$name"
$configFile = Join-Path $PSScriptRoot 'config.json'
$utf8 = New-Object Text.UTF8Encoding($false)

if ($Entfernen) {
    if (Test-Path $key) { Remove-Item $key }
    'Verbindung entfernt. Bitte die Erweiterung noch in edge://extensions loeschen.'
    return
}

# Vorhandene Werte als Vorschlag
$config = @{ inbox = 'C:\SEPA'; beraterId = ''; mandantId = ''; claimDays = 365 }
if (Test-Path $configFile) {
    $old = [IO.File]::ReadAllText($configFile) | ConvertFrom-Json
    foreach ($k in @($config.Keys)) { if ($old.$k) { $config[$k] = $old.$k } }
}
function Get-Value([string]$Given, [string]$Question, [string]$Default) {
    if ($Given) { return $Given }
    $hint = if ($Default) { " [$Default]" } else { '' }
    $in = Read-Host "$Question$hint"
    if ($in) { return $in.Trim() }
    $Default
}
$config.inbox = Get-Value $Inbox 'Ordner fuer die XML-Dateien' $config.inbox
$config.beraterId = Get-Value $BeraterId 'DATEV-Beraternummer' $config.beraterId
$config.mandantId = Get-Value $MandantId 'DATEV-Mandantennummer' $config.mandantId

if (-not [IO.Path]::IsPathRooted($config.inbox)) { throw 'Bitte einen vollstaendigen Ordnerpfad angeben, z. B. C:\SEPA' }
foreach ($k in 'beraterId', 'mandantId') {
    if ($config[$k] -notmatch '^\d+$') { throw "$k darf nur aus Ziffern bestehen" }
}
$null = New-Item -ItemType Directory -Force $config.inbox
[IO.File]::WriteAllText($configFile, ($config | ConvertTo-Json), $utf8)

# Erweiterungs-ID aus dem Schluessel im Manifest berechnen
$manifest = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'extension\manifest.json')) | ConvertFrom-Json
$hash = [Security.Cryptography.SHA256]::Create().ComputeHash([Convert]::FromBase64String($manifest.key))
$id = -join ($hash[0..15] | ForEach-Object { [char](97 + ($_ -shr 4)); [char](97 + ($_ -band 15)) })

$hostManifest = Join-Path $PSScriptRoot 'host\host-manifest.json'
$json = @{
    name = $name
    description = 'SEPA-Import fuer DATEV'
    path = (Join-Path $PSScriptRoot 'host\host.cmd')
    type = 'stdio'
    allowed_origins = @("chrome-extension://$id/")
} | ConvertTo-Json
[IO.File]::WriteAllText($hostManifest, $json, $utf8)

$null = New-Item -Path $key -Force
Set-Item -Path $key -Value $hostManifest

"Fertig. XML-Ordner: $($config.inbox)"
"Erweiterungs-ID: $id"
"Jetzt in edge://extensions laden: $(Join-Path $PSScriptRoot 'extension')"
