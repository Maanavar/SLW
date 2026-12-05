# Generates (or regenerates) the self-signed TLS cert nginx uses in
# docker-compose.prod.yml, for running production on the LAN before a real
# domain exists. Re-run this whenever the host's LAN IP changes, or once the
# 2-year cert is close to expiring.
#
# Once a real domain exists, stop using this script: get a CA-issued cert for
# that domain instead (e.g. via Let's Encrypt/certbot) and place it at
# certs\fullchain.pem / certs\privkey.pem in the same two file names.
#
# Usage: powershell -ExecutionPolicy Bypass -File scripts\generate-self-signed-cert.ps1 [-LanIp 192.168.1.7]

param(
    [string]$LanIp = ""
)

$opensslCandidates = @(
    "openssl",
    "C:\Program Files\Git\mingw64\bin\openssl.exe",
    "C:\Program Files\Git\usr\bin\openssl.exe"
)
$openssl = $null
foreach ($candidate in $opensslCandidates) {
    if (Get-Command $candidate -ErrorAction SilentlyContinue) { $openssl = $candidate; break }
}
if (-not $openssl) {
    Write-Host "ERROR: openssl not found. Install Git for Windows (bundles openssl) or OpenSSL directly." -ForegroundColor Red
    exit 1
}

if (-not $LanIp) {
    $LanIp = (Get-NetIPAddress -AddressFamily IPv4 |
        Where-Object { $_.IPAddress -like "192.168.*" -or $_.IPAddress -like "10.*" } |
        Select-Object -First 1 -ExpandProperty IPAddress)
    if (-not $LanIp) {
        Write-Host "ERROR: Could not detect a LAN IP. Pass one explicitly: -LanIp 192.168.1.7" -ForegroundColor Red
        exit 1
    }
    Write-Host "Detected LAN IP: $LanIp" -ForegroundColor Cyan
}

$certsDir = Join-Path $PSScriptRoot "..\certs"
if (-not (Test-Path $certsDir)) { New-Item -ItemType Directory -Path $certsDir | Out-Null }

$keyPath  = Join-Path $certsDir "privkey.pem"
$certPath = Join-Path $certsDir "fullchain.pem"

& $openssl req -x509 -nodes -newkey rsa:2048 `
    -keyout $keyPath -out $certPath -days 730 `
    -subj "/CN=slw-local" `
    -addext "subjectAltName=DNS:localhost,DNS:slw.local,IP:$LanIp,IP:127.0.0.1"

if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: certificate generation failed." -ForegroundColor Red
    exit 1
}

Write-Host "Certificate written to: $certPath" -ForegroundColor Green
Write-Host "Key written to:         $keyPath" -ForegroundColor Green
Write-Host "Covers: localhost, slw.local, $LanIp, 127.0.0.1" -ForegroundColor Green
Write-Host ""
Write-Host "Update CORS_ORIGIN in .env if the LAN IP changed, then: npm run prod:down; npm run prod:up" -ForegroundColor Yellow
