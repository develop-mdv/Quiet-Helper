[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)]
    [string[]] $Paths,
    [Parameter(Mandatory=$true)]
    [string] $ExpectedSubject
)
$ErrorActionPreference = 'Stop'
if ([string]::IsNullOrWhiteSpace($ExpectedSubject)) {
    throw 'Set WINDOWS_SIGNING_PUBLISHER_SUBJECT to the exact verified certificate subject.'
}
foreach ($file in $Paths) {
    $path = (Resolve-Path -LiteralPath $file).Path
    $signature = Get-AuthenticodeSignature -LiteralPath $path
    if ($signature.Status -ne 'Valid' -or
        $signature.SignatureType -ne 'Authenticode' -or
        $null -eq $signature.SignerCertificate) {
        throw "$file has no valid embedded Authenticode signature (status: $($signature.Status))."
    }
    if ($signature.SignerCertificate.Subject -cne $ExpectedSubject) {
        throw "$file was not signed by the approved publisher."
    }
    if ($null -eq $signature.TimeStamperCertificate) {
        throw "$file has no trusted signing timestamp."
    }
    Write-Host "Verified: $file; embedded Authenticode Valid; publisher and timestamp present."
}
