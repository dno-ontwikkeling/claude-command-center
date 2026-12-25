# Fails unless every program a signed release ships is Authenticode-signed and
# timestamped by the same signer as the app: every PE file in the unpacked app,
# the installer, the uninstaller inside it and the portable exe. The release
# workflow runs this before the upload (see docs/RELEASING.md).
param(
    [string]$DistDir = 'dist',
    [string]$ProductName = 'Command Center',
    # Full 7-Zip: the 7za electron-builder uses cannot open NSIS installers.
    [string]$SevenZip = (Join-Path $PSScriptRoot '..\node_modules\electron-winstaller\vendor\7z.exe')
)

$ErrorActionPreference = 'Stop'

$DistDir = (Resolve-Path -LiteralPath $DistDir).Path
$unpacked = Join-Path $DistDir 'win-unpacked'
$app = Join-Path $unpacked "$ProductName.exe"
if (-not (Test-Path -LiteralPath $app)) { Write-Host "App exe not found: $app"; exit 1 }

# By header, not by extension: a binary that electron-builder's signExts misses
# must still fail here.
function Test-ProgramFile([string]$Path) {
    $stream = [System.IO.File]::OpenRead($Path)
    try { return $stream.ReadByte() -eq 0x4D -and $stream.ReadByte() -eq 0x5A }
    finally { $stream.Dispose() }
}

$released = @(Get-ChildItem -LiteralPath $DistDir -Filter *.exe -File)
$setup = @($released | Where-Object { $_.Name -like "$ProductName Setup *.exe" })
$portable = @($released | Where-Object { $_.Name -like "$ProductName *.exe" -and $_.Name -notlike "$ProductName Setup *" })
if ($setup.Count -ne 1) { Write-Host "Installer not found: expected one '$ProductName Setup *.exe' in $DistDir, found $($setup.Count)"; exit 1 }
if ($portable.Count -ne 1) { Write-Host "Portable exe not found: expected one '$ProductName *.exe' in $DistDir, found $($portable.Count)"; exit 1 }

# Outside $DistDir: the release uploads dist\*.exe.
$temp = Join-Path ([System.IO.Path]::GetTempPath()) ('cc-verify-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $temp | Out-Null
try {
    $uninstallerName = "Uninstall $ProductName.exe"
    & $SevenZip e -y "-o$temp" $setup[0].FullName $uninstallerName -r | Out-Null
    $uninstaller = Join-Path $temp $uninstallerName
    if (-not (Test-Path -LiteralPath $uninstaller)) { Write-Host "Uninstaller not found in $($setup[0].Name)"; exit 1 }

    $files = @(Get-ChildItem -LiteralPath $unpacked -Recurse -File | Where-Object { Test-ProgramFile $_.FullName } | ForEach-Object { $_.FullName })
    $files += @($released | ForEach-Object { $_.FullName })
    $files += $uninstaller

    $signer = (Get-AuthenticodeSignature -LiteralPath $app).SignerCertificate.Subject
    $failures = @()
    foreach ($file in $files) {
        $signature = Get-AuthenticodeSignature -LiteralPath $file
        $problem = if ($signature.Status -ne 'Valid') { "signature is $($signature.Status)" }
            elseif ($signature.SignatureType -ne 'Authenticode') { "only a $($signature.SignatureType) signature" }
            elseif (-not $signature.TimeStamperCertificate) { 'no timestamp' }
            elseif ($signature.SignerCertificate.Subject -ne $signer) { "signed by $($signature.SignerCertificate.Subject), not by the app's signer" }
        if ($problem) { $failures += "$($file.Replace($temp, '(installer)').Replace($DistDir, 'dist')): $problem" }
    }
}
finally {
    Remove-Item -LiteralPath $temp -Recurse -Force -ErrorAction SilentlyContinue
}

if ($failures) {
    Write-Host "$($failures.Count) of $($files.Count) files are not properly signed:"
    $failures | ForEach-Object { Write-Host "  $_" }
    exit 1
}
Write-Host "$($files.Count) files signed and timestamped by $signer"
