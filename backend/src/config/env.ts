import { config } from 'dotenv';

config();

function parsePort(rawValue: string | undefined): number {
  const parsed = Number(rawValue ?? '3000');
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid PORT value: ${rawValue ?? '(undefined)'}`);
  }
  return parsed;
}

function parseSessionHours(rawValue: string | undefined): number {
  const parsed = Number(rawValue ?? '12');
  if (!Number.isFinite(parsed) || parsed < 1 || parsed > 168) {
    throw new Error(`Invalid AUTH_SESSION_HOURS value: ${rawValue ?? '(undefined)'}`);
  }
  return parsed;
}

function parseBoolean(rawValue: string | undefined, defaultValue: boolean): boolean {
  if (rawValue === undefined) {
    return defaultValue;
  }
  return rawValue.trim().toLowerCase() === 'true';
}

function parseNonNegativeInt(
  rawValue: string | undefined,
  fallback: number,
  label: string
): number {
  if (rawValue === undefined || rawValue.trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(rawValue, 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new Error(`Invalid ${label} value: ${rawValue}`);
  }
  return parsed;
}

function parseTimeOfDay(rawValue: string | undefined, fallback: string): string {
  const value = rawValue === undefined || rawValue.trim() === '' ? fallback : rawValue.trim();
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new Error(`Invalid BACKUP_SCHEDULE_TIME value: ${rawValue ?? '(undefined)'}`);
  }
  return value;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? 'development',
  port: parsePort(process.env.PORT),
  databaseUrl: process.env.DATABASE_URL ?? '',
  corsOrigin: (process.env.CORS_ORIGIN ?? 'http://localhost:5173').split(',').map((o) => o.trim()),
  adminApiKey: process.env.ADMIN_API_KEY ?? '',
  authDefaultAdminEmail: process.env.AUTH_DEFAULT_ADMIN_EMAIL ?? 'local-admin@slw.local',
  // Off unless asked for: a shared key that logs in with no user record cannot be attributed.
  allowLegacyApiKeyLogin: parseBoolean(process.env.AUTH_ALLOW_LEGACY_API_KEY_LOGIN, false),
  authSessionSecret: process.env.AUTH_SESSION_SECRET ?? process.env.ADMIN_API_KEY ?? '',
  authSessionHours: parseSessionHours(process.env.AUTH_SESSION_HOURS),
  backupDirectory: process.env.BACKUP_DIRECTORY ?? '../backups',
  // Optional second location (another disk, a synced folder, a NAS share) every backup is copied to.
  backupCopyDirectory: process.env.BACKUP_COPY_DIRECTORY?.trim() ?? '',
  backupScheduleHours: parseNonNegativeInt(
    process.env.BACKUP_SCHEDULE_HOURS,
    24,
    'BACKUP_SCHEDULE_HOURS'
  ),
  backupScheduleTime: parseTimeOfDay(process.env.BACKUP_SCHEDULE_TIME, '21:00'),
  backupRetentionDays: parseNonNegativeInt(
    process.env.BACKUP_RETENTION_DAYS,
    30,
    'BACKUP_RETENTION_DAYS'
  ),
  sentryDsn: process.env.SENTRY_DSN ?? '',
};

if (!env.databaseUrl) {
  throw new Error('DATABASE_URL is required. Copy backend/.env.example to backend/.env');
}

if (!env.authSessionSecret) {
  throw new Error('AUTH_SESSION_SECRET or ADMIN_API_KEY is required for authentication.');
}

export const isDevelopment = env.nodeEnv !== 'production';

// Values copied from .env.example / docs. Signing sessions with a published secret is the same
// as having no secret.
const KNOWN_EXAMPLE_SECRETS = new Set([
  'change-this-in-production',
  'slw-local-admin-key',
  'change-me',
  'change-me-in-production',
]);

if (!isDevelopment) {
  const exampleSetting = [
    ['AUTH_SESSION_SECRET', env.authSessionSecret],
    ['ADMIN_API_KEY', env.adminApiKey],
  ].find(([, value]) => KNOWN_EXAMPLE_SECRETS.has(value.trim().toLowerCase()));
  if (exampleSetting) {
    throw new Error(
      `${exampleSetting[0]} is still an example value. Set a unique secret before running in production.`
    );
  }

  // Warn rather than refuse: a working deployment should not stop booting over strength alone.
  if (!process.env.AUTH_SESSION_SECRET) {
    console.warn('[security] AUTH_SESSION_SECRET is not set; sessions are signed with ADMIN_API_KEY.');
  } else if (env.authSessionSecret.length < 32) {
    console.warn('[security] AUTH_SESSION_SECRET is shorter than 32 characters.');
  } else if (env.authSessionSecret === env.adminApiKey) {
    console.warn('[security] AUTH_SESSION_SECRET is identical to ADMIN_API_KEY; use separate secrets.');
  }
  if (env.allowLegacyApiKeyLogin) {
    console.warn('[security] AUTH_ALLOW_LEGACY_API_KEY_LOGIN=true: the shared key can log in without a user account.');
  }
}
