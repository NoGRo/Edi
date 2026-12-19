$ErrorActionPreference = "Stop"

$sdkDirectory = Join-Path (Split-Path -Parent $PSScriptRoot) "Edi.Core\Device\Lovense"
$dllDownload = [System.IO.Path]::GetTempFileName()
$catalogDownload = [System.IO.Path]::GetTempFileName()

try {
    Invoke-WebRequest -Uri "https://developer.lovense.com/LovenseBLE_Lib.dll" -OutFile $dllDownload
    Invoke-WebRequest -Uri "https://developer.lovense.com/LovenseToySupportConfig.csv" -OutFile $catalogDownload

    $dll = [System.IO.File]::ReadAllBytes($dllDownload)
    if ($dll.Length -lt 64 -or [BitConverter]::ToUInt16($dll, 0) -ne 0x5A4D) {
        throw "The downloaded Lovense DLL is not a Windows executable."
    }

    $peOffset = [BitConverter]::ToInt32($dll, 60)
    if ($peOffset -lt 0 -or $peOffset -gt $dll.Length - 6 -or
        [BitConverter]::ToUInt32($dll, $peOffset) -ne 0x4550 -or
        [BitConverter]::ToUInt16($dll, $peOffset + 4) -ne 0x8664) {
        throw "The downloaded Lovense DLL is not an x64 Windows binary."
    }

    $catalogHeader = Get-Content -LiteralPath $catalogDownload -TotalCount 2
    if ($catalogHeader[0] -ne ",symbol,type,showName,func" -or
        $catalogHeader[1] -notmatch '^0,(\d+(\.\d+)*),version,,') {
        throw "The downloaded Lovense capability catalog has an unexpected format."
    }
    $catalogVersion = $Matches[1]

    $dllPath = Join-Path $sdkDirectory "LovenseBLE_Lib.dll"
    Copy-Item -LiteralPath $dllDownload -Destination $dllPath -Force
    Copy-Item -LiteralPath $catalogDownload -Destination (Join-Path $sdkDirectory "LovenseToySupportConfig.csv") -Force

    Write-Host "Updated the official Lovense BLE DLL and catalog version $catalogVersion."
    Get-FileHash -LiteralPath $dllPath -Algorithm SHA256
}
finally {
    Remove-Item -LiteralPath $dllDownload, $catalogDownload -Force
}
