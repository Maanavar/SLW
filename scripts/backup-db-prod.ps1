# SLW PRODUCTION Database Backup Script
# Takes a plain pg_dump of the production database, independent of the
# app's own JSON backup (see /api/admin/backups) and of BACKUP_COPY_DIRECTORY.
# Run this from the production host, with the prod stack up (npm run prod:up).
# Usage: powershell -ExecutionPolicy Bypass -File scripts\backup-db-prod.ps1

$CONTAINER   = "slw-postgres-prod"
$DB_NAME     = "slw_prod"
$DB_USER     = "slw_admin"
$BACKUP_DIR  = Join-Path $PSScriptRoot "..\backups"
$KEEP_DAYS   = 30

if (-not (Test-Path $BACKUP_DIR)) {
    New-Item -ItemType Directory -Path $BACKUP_DIR | Out-Null
}

$dockerRunning = docker info 2>&1
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: Docker is not running." -ForegroundColor Red
    exit 1
}

$containerStatus = docker inspect -f "{{.State.Running}}" $CONTAINER 2>&1
if ($containerStatus -ne "true") {
    Write-Host "ERROR: Container '$CONTAINER' is not running. Run: npm run prod:up" -ForegroundColor Red
    exit 1
}

$timestamp  = Get-Date -Format "yyyyMMdd_HHmm"
$backupFile = Join-Path $BACKUP_DIR "slw_prod_$timestamp.sql"

Write-Host "Creating PRODUCTION backup: slw_prod_$timestamp.sql ..." -ForegroundColor Cyan
# Dump and copy as files, never through a PowerShell pipe: Windows PowerShell 5.1 adds a BOM and
# rewrites LF to CRLF, which puts a stray \r at the end of every COPY row on restore.
$remoteFile = "/tmp/$([IO.Path]::GetFileName($backupFile))"
docker exec $CONTAINER pg_dump -U $DB_USER -f $remoteFile $DB_NAME
if ($LASTEXITCODE -eq 0) { docker cp "${CONTAINER}:$remoteFile" $backupFile | Out-Null }
docker exec $CONTAINER rm -f $remoteFile | Out-Null

if ($LASTEXITCODE -ne 0 -or -not (Test-Path $backupFile) -or (Get-Item $backupFile).Length -lt 100) {
    Write-Host "ERROR: Backup failed or file is empty." -ForegroundColor Red
    Remove-Item $backupFile -ErrorAction SilentlyContinue
    exit 1
}

$sizeMB = [math]::Round((Get-Item $backupFile).Length / 1MB, 2)
Write-Host "Backup saved: $backupFile ($sizeMB MB)" -ForegroundColor Green
Write-Host "Copy this file off the host (USB / cloud storage) before any risky change." -ForegroundColor Yellow

$cutoff = (Get-Date).AddDays(-$KEEP_DAYS)
$old = Get-ChildItem $BACKUP_DIR -Filter "slw_prod_*.sql" | Where-Object { $_.LastWriteTime -lt $cutoff }
if ($old) {
    $old | Remove-Item
    Write-Host "Cleaned up $($old.Count) old production backup(s) (older than $KEEP_DAYS days)." -ForegroundColor Yellow
}

Write-Host "Done." -ForegroundColor Green
