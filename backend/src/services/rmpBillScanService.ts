import Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { prisma } from '../db/prisma';
import { HttpError } from '../middleware/httpError';
import { isLocalDateString } from '../utils/date';
import { detectImageType, type SupportedImageType } from '../utils/imageBytes';
import { RMP_HANDLER_NAMES, type RmpHandlerName } from './rmpBillNoService';
import { readDcNumberOffline } from './rmpDcOcrService';

const SCAN_MODEL = 'claude-opus-5-5';
const OTHER_WORK_TYPE_NAME = 'other';

export const SCAN_FIELDS = [
  'dcNo',
  'date',
  'vehicleNo',
  'vehicleModel',
  'roNo',
  'lines',
  'handler',
] as const;
export type ScanField = (typeof SCAN_FIELDS)[number];

// Learned from labelled slips (DC 374/375 Raja, 1101 Bhai, 1109 Boopathy). DC pads run out
// and new ones bring new ranges, so treat these as hints and keep the handler a suggestion.
const RMP_HANDLER_HINTS = `
- DC numbers in the 37x range (e.g. 374, 375) have been Raja's. More than one person signs for
  Raja: one signature starts with "P", another is a loop-style scrawl, both in the Works Manager box.
- DC numbers in the 110x range (e.g. 1101, 1109) have been Bhai's or Boopathy's:
  - Bhai: signature starts with "Z" (reads like "Z. Abdul"), signed in the Supervisor box.
  - Boopathy: a loopy scrawl with no clear letters, signed in the Works Manager box.`;

const ScanOutputSchema = z.object({
  dcNo: z.string().nullable(),
  date: z.string().nullable(),
  vehicleNo: z.string().nullable(),
  vehicleModel: z.string().nullable(),
  roNo: z.string().nullable(),
  lines: z.array(
    z.object({
      text: z.string(),
      workTypeName: z.string().nullable(),
      quantity: z.number(),
    })
  ),
  handler: z.enum(RMP_HANDLER_NAMES).nullable(),
  handlerReason: z.string(),
  uncertainFields: z.array(z.enum(SCAN_FIELDS)),
});
type ScanOutput = z.infer<typeof ScanOutputSchema>;

export interface RmpBillScanLine {
  text: string;
  workTypeName: string | null;
  quantity: number;
}

export type ScanSource = 'claude' | 'offline';

export interface RmpBillScanResult {
  source: ScanSource;
  // Set when the result is weaker than normal, e.g. Claude was unavailable and the
  // offline reader stood in. Shown to the user as-is.
  notice: string | null;
  dcNo: string | null;
  date: string | null;
  vehicleNo: string | null;
  vehicleModel: string | null;
  roNo: string | null;
  lines: RmpBillScanLine[];
  handler: RmpHandlerName | null;
  handlerReason: string;
  uncertainFields: ScanField[];
}

export type ScanImageMediaType = SupportedImageType;

function buildSystemPrompt(today: string, workTypeNames: string[]): string {
  return `You read photos of Ramani Motors "WORK ORDER" slips (a Mahindra dealer). Ramani Motors sends one with each vehicle job to Siva Lathe Works. The photo may be sideways or upside down. Most of it is handwritten.

Read these fields:
- dcNo: the printed number at the top right, just below the Mahindra logo. Digits only.
- date: from the "Date:" box, written dd/mm/yy or dd/mm. Return YYYY-MM-DD. When the year is missing, use the year that puts the date on or before today (${today}) and closest to it.
- vehicleNo: the Indian registration number, e.g. "TN 39 CD 2866". It may be on the "To" lines or inside Particulars.
- vehicleModel: the vehicle model, e.g. Scorpio, XUV 700, Bolero Pickup, Maxx Pickup. It may be on the "To" lines or inside Particulars.
- roNo: the RO number. It is usually in the "Regn.No." box (despite the label, that box holds the RO number, not the vehicle number) or written as "RO: ..." inside Particulars. Digits only.
- lines: one entry per work item in Particulars. Skip lines that are only the vehicle number, model or RO number. text is what is written; quantity is the Qty column (1 if blank). workTypeName is the closest work type from the list below, copied exactly, or null when none fits. At this shop "Facing" means "Skimming", so "Flywheel Facing" is "Flywheel Skimming".
- Ignore the Rs. column and every amount.
- handler: which Ramani Motors handler the slip belongs to, from the DC number and the signature. Use null when the clues don't point to one handler. handlerReason says in one short sentence what you based it on.
${RMP_HANDLER_HINTS}

Use null for a field you cannot find; do not guess. List in uncertainFields every field you could not read confidently, so a person checks it.

Work types:
${workTypeNames.map((name) => `- ${name}`).join('\n')}`;
}

function todayInShopTimezone(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
}

function digitsOrNull(value: string | null): string | null {
  const digits = (value ?? '').replace(/\D/g, '');
  return digits.length > 0 ? digits : null;
}

export function normalizeVehicleNo(value: string | null): { value: string | null; valid: boolean } {
  const compact = (value ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!compact) return { value: null, valid: true };
  const match = compact.match(/^([A-Z]{2})(\d{1,2})([A-Z]{0,3})(\d{1,4})$/);
  if (!match) return { value: compact, valid: false };
  const [, state, district, series, number] = match;
  // The books hold vehicle numbers without spaces; keep scans in the same form.
  return { value: `${state}${district}${series}${number}`, valid: true };
}

export function normalizeScanOutput(
  raw: ScanOutput,
  workTypeNames: string[],
  today: string
): RmpBillScanResult {
  const uncertain = new Set<ScanField>(raw.uncertainFields);

  let date = raw.date?.trim() || null;
  if (date && (!isLocalDateString(date) || date > today)) {
    uncertain.add('date');
    if (!isLocalDateString(date)) date = null;
  }

  const vehicle = normalizeVehicleNo(raw.vehicleNo);
  if (!vehicle.valid) uncertain.add('vehicleNo');

  const byLowerName = new Map(workTypeNames.map((name) => [name.trim().toLowerCase(), name]));
  const otherWorkType = byLowerName.get(OTHER_WORK_TYPE_NAME) ?? null;
  const lines = raw.lines
    .filter((line) => line.text.trim().length > 0)
    .map((line) => {
      const matched = line.workTypeName ? byLowerName.get(line.workTypeName.trim().toLowerCase()) : undefined;
      if (!matched) uncertain.add('lines');
      return {
        text: line.text.trim(),
        workTypeName: matched ?? otherWorkType,
        quantity: Number.isFinite(line.quantity) && line.quantity > 0 ? line.quantity : 1,
      };
    });

  if (!raw.handler) uncertain.add('handler');

  const result: RmpBillScanResult = {
    source: 'claude',
    notice: null,
    dcNo: digitsOrNull(raw.dcNo),
    date,
    vehicleNo: vehicle.value,
    vehicleModel: raw.vehicleModel?.trim() || null,
    roNo: digitsOrNull(raw.roNo),
    lines,
    handler: raw.handler,
    handlerReason: raw.handlerReason.trim(),
    uncertainFields: [],
  };
  if (!result.dcNo) uncertain.add('dcNo');
  if (!result.date) uncertain.add('date');
  if (!result.vehicleNo) uncertain.add('vehicleNo');
  result.uncertainFields = SCAN_FIELDS.filter((field) => uncertain.has(field));
  return result;
}

let client: Anthropic | null = null;
function getClient(): Anthropic {
  if (!client) client = new Anthropic();
  return client;
}

export function getScanMode(): ScanSource {
  const hasKey = Boolean(process.env.ANTHROPIC_API_KEY?.trim() || process.env.ANTHROPIC_AUTH_TOKEN?.trim());
  return hasKey ? 'claude' : 'offline';
}

class ClaudeUnavailableError extends Error {}

function describeClaudeFailure(error: unknown): string | null {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) {
    return 'The Claude API key was rejected. Check ANTHROPIC_API_KEY.';
  }
  if (error instanceof Anthropic.RateLimitError) return 'Claude is busy right now.';
  if (error instanceof Anthropic.BadRequestError) return 'Claude could not accept this photo.';
  if (error instanceof Anthropic.APIConnectionError) return 'Could not reach Claude (no internet?).';
  if (error instanceof Anthropic.APIError) return `Claude returned an error (${error.status ?? 'unknown'}).`;
  if (error instanceof Anthropic.AnthropicError) return 'Claude is not set up on this server.';
  if (error instanceof ClaudeUnavailableError) return error.message;
  return null;
}

async function readWithClaude(image: { mediaType: ScanImageMediaType; dataBase64: string }) {
  const workTypes = await prisma.workType.findMany({
    where: { isActive: true },
    select: { name: true },
    orderBy: { name: 'asc' },
  });
  const workTypeNames = workTypes.map((workType) => workType.name);
  const today = todayInShopTimezone();

  const response = await getClient().beta.messages.parse({
    model: SCAN_MODEL,
    max_tokens: 16000,
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    output_config: { effort: 'high', format: betaZodOutputFormat(ScanOutputSchema) },
    system: buildSystemPrompt(today, workTypeNames),
    messages: [
      {
        role: 'user',
        content: [
          {
            type: 'image',
            source: { type: 'base64', media_type: image.mediaType, data: image.dataBase64 },
          },
          { type: 'text', text: 'Read this work-order slip.' },
        ],
      },
    ],
  });

  if (response.stop_reason === 'refusal' || !response.parsed_output) {
    throw new ClaudeUnavailableError('Claude could not read this slip.');
  }
  return normalizeScanOutput(response.parsed_output, workTypeNames, today);
}

async function readOffline(imageBytes: Buffer, notice: string | null): Promise<RmpBillScanResult> {
  const { dcNo } = await readDcNumberOffline(imageBytes);
  return {
    source: 'offline',
    notice,
    dcNo,
    date: null,
    vehicleNo: null,
    vehicleModel: null,
    roNo: null,
    lines: [],
    handler: null,
    handlerReason: '',
    uncertainFields: dcNo ? [] : ['dcNo'],
  };
}

export async function scanRmpBill(image: {
  mediaType: ScanImageMediaType;
  dataBase64: string;
}): Promise<RmpBillScanResult> {
  const imageBytes = Buffer.from(image.dataBase64, 'base64');
  const actualType = detectImageType(imageBytes);
  if (!actualType) {
    throw new HttpError(400, 'That file is not a JPEG or PNG photo.');
  }
  const checkedImage = { mediaType: actualType, dataBase64: image.dataBase64 };

  if (getScanMode() === 'offline') {
    return readOffline(imageBytes, null);
  }

  try {
    return await readWithClaude(checkedImage);
  } catch (error) {
    const reason = describeClaudeFailure(error);
    if (!reason) throw error;
    console.warn(`RMP DC scan: Claude unavailable, using offline reader. ${reason}`);
    return readOffline(imageBytes, `${reason} Only the DC number was read; fill in the rest by hand.`);
  }
}
