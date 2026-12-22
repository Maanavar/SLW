# Sets a new login password for the LIVE SLW and signs out every device.
# Usage: powershell -ExecutionPolicy Bypass -File scripts\set-password-prod.ps1 [-Email someone@example.com]

param(
    [string]$Email = "",
    [string]$Database = "slw_prod"
)

$CONTAINER = "slw-backend-prod"
$MIN_LENGTH = 10

function ConvertTo-PlainText([Security.SecureString]$Secure) {
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($Secure)
    try { [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer) }
}

if ((docker inspect -f "{{.State.Running}}" $CONTAINER) -ne "true") {
    Write-Host "ERROR: SLW is not running. Run: npm run prod:up" -ForegroundColor Red
    exit 1
}

$first = ConvertTo-PlainText (Read-Host "New password (at least $MIN_LENGTH characters)" -AsSecureString)
$second = ConvertTo-PlainText (Read-Host "Type it again" -AsSecureString)
if ($first -cne $second) {
    Write-Host "The two passwords do not match. Nothing was changed." -ForegroundColor Red
    exit 1
}
if ($first.Length -lt $MIN_LENGTH -or $first -ne $first.Trim()) {
    Write-Host "Use at least $MIN_LENGTH characters, with no space at the start or end. Nothing was changed." -ForegroundColor Red
    exit 1
}

# No double quotes inside: Windows PowerShell 5.1 strips them when calling docker.
$js = @'
process.env.DATABASE_URL = process.env.DATABASE_URL.replace('/slw_prod?', '/' + process.env.SLW_DB + '?');
const { PrismaClient } = require('@prisma/client');
const { hashPassword } = require('./dist/src/services/passwordService.js');
const prisma = new PrismaClient();
let input = '';
process.stdin.on('data', (chunk) => { input += chunk; }).on('end', async () => {
  try {
    const password = Buffer.from(input.trim(), 'base64').toString('utf8');
    const email = process.env.SLW_EMAIL;
    const users = await prisma.user.findMany({ where: { isActive: true, ...(email ? { email } : {}) } });
    if (users.length !== 1) throw new Error('Found ' + users.length + ' matching active users. Pass -Email to choose one.');
    await prisma.user.update({
      where: { id: users[0].id },
      data: { passwordHash: await hashPassword(password), tokenVersion: { increment: 1 } },
    });
    console.log('Password changed. Every device must sign in again.');
  } catch (error) {
    console.error('Password NOT changed: ' + error.message);
    process.exitCode = 1;
  } finally {
    await prisma.$disconnect();
  }
});
'@

# Base64 keeps any character safe through the PowerShell pipe, and stdin keeps it out of process lists.
$encoded = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($first))
$encoded | docker exec -i -e "SLW_DB=$Database" -e "SLW_EMAIL=$Email" $CONTAINER node -e $js
exit $LASTEXITCODE
