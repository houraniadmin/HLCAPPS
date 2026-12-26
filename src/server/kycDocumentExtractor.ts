import { GoogleGenAI } from '@google/genai';
import path from 'path';
import type { KycDocExtractionStatus, KycDocType } from '../types/domain.ts';

const VALID_DOC_TYPES = new Set<KycDocType>([
  'emirates_id',
  'passport',
  'trade_license_cr',
  'visa',
  'sof_statement',
  'moa_aoa',
  'ubo_chart',
  'other',
]);

let cachedClient: GoogleGenAI | null = null;
let cachedKey = '';

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = (process.env.GEMINI_API_KEY ?? '').trim();
  if (!apiKey) return null;
  if (!cachedClient || cachedKey !== apiKey) {
    cachedClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
    cachedKey = apiKey;
  }
  return cachedClient;
}

export function inferMimeType(fileName: string): string {
  const ext = path.extname(fileName || '').toLowerCase();
  switch (ext) {
    case '.pdf':
      return 'application/pdf';
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.txt':
      return 'text/plain';
    case '.docx':
      return 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    case '.doc':
      return 'application/msword';
    default:
      return 'application/octet-stream';
  }
}

export interface KycExtractionOutput {
  status: KycDocExtractionStatus;
  docType: KycDocType;
  holderName: string;
  documentNumber: string;
  issueDate: string;
  expiryDate: string;
  issuingCountry: string;
  note: string;
  rawJson: Record<string, unknown>;
}

function normalizeDate(val: unknown): string {
  if (typeof val !== 'string') return '';
  const trimmed = val.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  // Support DD/MM/YYYY or DD-MM-YYYY common on UAE IDs and Trade Licenses
  const dmy = trimmed.match(/^(\d{2})[/-](\d{2})[/-](\d{4})$/);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return '';
}

function normalizeStr(val: unknown, maxLen = 160): string {
  return typeof val === 'string' ? val.trim().slice(0, maxLen) : '';
}

function guessDocTypeFromName(fileName: string): KycDocType {
  const n = fileName.toLowerCase();
  if (n.includes('emirates') || n.includes('eid')) return 'emirates_id';
  if (n.includes('passport')) return 'passport';
  if (n.includes('trade') || n.includes('license') || n.includes('licence') || /\bcr\b/.test(n)) {
    return 'trade_license_cr';
  }
  if (n.includes('visa')) return 'visa';
  if (n.includes('bank') || n.includes('sof') || n.includes('statement')) return 'sof_statement';
  if (n.includes('moa') || n.includes('aoa')) return 'moa_aoa';
  if (n.includes('ubo') || n.includes('ownership')) return 'ubo_chart';
  return 'other';
}

export async function extractKycDocumentFields(params: {
  fileName: string;
  buffer: Buffer;
  mimeType?: string;
}): Promise<KycExtractionOutput> {
  const mimeType = params.mimeType || inferMimeType(params.fileName);
  const guessedType = guessDocTypeFromName(params.fileName);

  const supportsMultimodal =
    mimeType === 'application/pdf' || mimeType === 'image/png' || mimeType === 'image/jpeg';

  if (!supportsMultimodal) {
    return {
      status: 'skipped',
      docType: guessedType,
      holderName: '',
      documentNumber: '',
      issueDate: '',
      expiryDate: '',
      issuingCountry: '',
      note: `Automated extraction supports PDF, PNG, and JPEG files. Please enter details manually for "${params.fileName}".`,
      rawJson: {},
    };
  }

  const ai = getGeminiClient();
  if (!ai) {
    return {
      status: 'failed',
      docType: guessedType,
      holderName: '',
      documentNumber: '',
      issueDate: '',
      expiryDate: '',
      issuingCountry: '',
      note: 'Automated extraction service is not configured (GEMINI_API_KEY missing in server secrets). Enter details manually below.',
      rawJson: {},
    };
  }

  // Avoid exceeding inline payload limits for very large files
  if (params.buffer.length > 6 * 1024 * 1024) {
    return {
      status: 'skipped',
      docType: guessedType,
      holderName: '',
      documentNumber: '',
      issueDate: '',
      expiryDate: '',
      issuingCountry: '',
      note: 'File exceeds the 6 MB automated extraction limit. Enter details manually below.',
      rawJson: {},
    };
  }

  const base64Data = params.buffer.toString('base64');
  const inputBlock =
    mimeType === 'application/pdf'
      ? { type: 'document' as const, mime_type: mimeType, data: base64Data }
      : { type: 'image' as const, mime_type: mimeType, data: base64Data };

  const requestBody = {
    store: false as const,
    system_instruction:
      'You are a careful KYC/KYB compliance document reader. Extract ONLY fields that are clearly visible in the uploaded document (Emirates ID, Passport, Commercial Registration / Trade License, Visa, Bank Statement / SoF, MoA/AoA, or UBO Chart). Never guess, invent, or fabricate missing values—return empty string "" for any field not clearly readable. Format all dates strictly as YYYY-MM-DD.',
    input: [
      inputBlock,
      {
        type: 'text' as const,
        text: `Read this document ("${params.fileName}") and extract: docType (one of emirates_id, passport, trade_license_cr, visa, sof_statement, moa_aoa, ubo_chart, other), holderName (full person or company name), documentNumber (Emirates ID like 784-..., passport number, CR/license number, or statement reference), issueDate (YYYY-MM-DD), expiryDate (YYYY-MM-DD), issuingCountry, confidence (high, medium, low), and a concise 1-sentence factual summary of what was read.`,
      },
    ],
    response_format: {
      type: 'text' as const,
      mime_type: 'application/json' as const,
      schema: {
        type: 'object' as const,
        properties: {
          docType: { type: 'string' as const },
          holderName: { type: 'string' as const },
          documentNumber: { type: 'string' as const },
          issueDate: { type: 'string' as const },
          expiryDate: { type: 'string' as const },
          issuingCountry: { type: 'string' as const },
          confidence: { type: 'string' as const },
          summary: { type: 'string' as const },
        },
        required: ['docType', 'holderName', 'documentNumber', 'issueDate', 'expiryDate', 'issuingCountry'],
      },
    },
    generation_config: {
      thinking_level: 'minimal' as const,
    },
  };

  async function runExtractionAttempt(model: string, timeoutMs: number): Promise<string> {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    try {
      const interaction = await Promise.race([
        ai!.interactions.create(
          { model, ...requestBody },
          { signal: controller.signal }
        ),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => {
            controller.abort();
            reject(new Error(`Timed out after ${Math.round(timeoutMs / 1000)}s.`));
          }, timeoutMs);
        }),
      ]);
      const text = interaction.output_text?.trim() ?? '';
      if (!text) {
        throw new Error('Empty extraction response received.');
      }
      return text;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  const attempts: Array<{ model: string; timeoutMs: number }> = [
    { model: 'gemini-3.5-flash-lite', timeoutMs: 35_000 },
    { model: 'gemini-helium', timeoutMs: 25_000 },
  ];

  let rawText = '';
  let lastErr: unknown = null;
  for (const attempt of attempts) {
    try {
      rawText = await runExtractionAttempt(attempt.model, attempt.timeoutMs);
      lastErr = null;
      break;
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      console.warn(`[KYC Extract] ${attempt.model} failed (${errMsg}).`);
      // Do not retry on auth/invalid-key errors
      if (/API_KEY_INVALID|PERMISSION_DENIED|\b403\b|\b401\b/i.test(errMsg)) {
        break;
      }
    }
  }

  if (!rawText) {
    const msg = lastErr instanceof Error ? lastErr.message : 'Extraction request failed.';
    return {
      status: 'failed',
      docType: guessedType,
      holderName: '',
      documentNumber: '',
      issueDate: '',
      expiryDate: '',
      issuingCountry: '',
      note: `Automated extraction failed (${msg.slice(0, 180)}). Please click Re-run Auto-Extract or enter details manually below.`,
      rawJson: {},
    };
  }

  try {
    const parsed = JSON.parse(rawText) as Record<string, unknown>;
    const rawDocType = normalizeStr(parsed.docType, 40) as KycDocType;
    const docType: KycDocType = VALID_DOC_TYPES.has(rawDocType) ? rawDocType : guessedType;
    const holderName = normalizeStr(parsed.holderName, 160);
    const documentNumber = normalizeStr(parsed.documentNumber, 100);
    const issueDate = normalizeDate(parsed.issueDate);
    const expiryDate = normalizeDate(parsed.expiryDate);
    const issuingCountry = normalizeStr(parsed.issuingCountry, 80);
    const confidence = normalizeStr(parsed.confidence, 20);
    const summary = normalizeStr(parsed.summary, 280);

    const foundFields = [holderName, documentNumber, issueDate, expiryDate, issuingCountry].filter(Boolean).length;
    let status: KycDocExtractionStatus = 'extracted';
    let note = '';

    if (foundFields === 0) {
      status = 'failed';
      note = 'No structured fields could be reliably read from this document. Please enter details manually below.';
    } else if (!documentNumber && !expiryDate) {
      status = 'partial';
      note = `${summary || 'Partial fields extracted.'} Please verify and complete missing fields manually.`;
    } else {
      status = foundFields >= 3 ? 'extracted' : 'partial';
      note = `Auto-extracted (${confidence || 'review'} confidence) — analyst must verify before committing. ${summary}`.trim();
    }

    return {
      status,
      docType,
      holderName,
      documentNumber,
      issueDate,
      expiryDate,
      issuingCountry,
      note,
      rawJson: parsed,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Invalid extraction output.';
    return {
      status: 'failed',
      docType: guessedType,
      holderName: '',
      documentNumber: '',
      issueDate: '',
      expiryDate: '',
      issuingCountry: '',
      note: `Automated extraction failed (${msg.slice(0, 180)}). Please enter details manually below.`,
      rawJson: {},
    };
  }
}
