export const SYSTEM_SETTING_KEYS = {
  DEFAULT_FINAL_EVALUATION: 'DEFAULT_FINAL_EVALUATION',
  DEFAULT_CRITERIOS_AVALIACAO_PROGRAMA: 'DEFAULT_CRITERIOS_AVALIACAO_PROGRAMA',
  GOOGLE_SHEETS_SPREADSHEET_ID: 'GOOGLE_SHEETS_SPREADSHEET_ID',
  GOOGLE_SHEETS_RANGE: 'GOOGLE_SHEETS_RANGE',
} as const;

export const ALLOWED_SYSTEM_SETTING_KEYS: readonly string[] = Object.values(
  SYSTEM_SETTING_KEYS
);

export const DEFAULT_GOOGLE_SHEETS_RANGE = 'Agrupamentos!A1:AF1000';
export const DEFAULT_GOOGLE_SHEETS_CELLS = 'A1:AF1000';

const SPREADSHEET_ID_REGEX = /^[a-zA-Z0-9_-]{15,120}$/;
const GOOGLE_SHEETS_URL_REGEX =
  /^https?:\/\/docs\.google\.com\/spreadsheets\/(?:u\/\d+\/)?d\/([a-zA-Z0-9_-]+)(?:[/?#].*)?$/i;

export function extractSpreadsheetId(
  rawInput: string | null | undefined
): { ok: true; id: string } | { ok: false; error: string } {
  const trimmed = rawInput?.trim() ?? '';
  if (!trimmed) {
    return {
      ok: false,
      error: 'Informe o link ou ID da planilha do Google Sheets.',
    };
  }

  if (/^https?:\/\//i.test(trimmed) || trimmed.includes('docs.google.com')) {
    const withProtocol = /^https?:\/\//i.test(trimmed)
      ? trimmed
      : `https://${trimmed}`;
    const match = withProtocol.match(GOOGLE_SHEETS_URL_REGEX);
    if (!match) {
      return {
        ok: false,
        error:
          'Link inválido. Cole a URL completa do Google Sheets (ex.: https://docs.google.com/spreadsheets/d/...).',
      };
    }
    const extracted = match[1];
    if (!SPREADSHEET_ID_REGEX.test(extracted)) {
      return {
        ok: false,
        error: 'O ID extraído do link do Google Sheets é inválido.',
      };
    }
    return { ok: true, id: extracted };
  }

  if (!SPREADSHEET_ID_REGEX.test(trimmed)) {
    return {
      ok: false,
      error:
        'ID da planilha inválido. Cole o link completo do Google Sheets ou apenas o ID alfanumérico.',
    };
  }

  return { ok: true, id: trimmed };
}

export function normalizeSheetRange(
  rawRange: string | null | undefined,
  fallbackDefault: string = DEFAULT_GOOGLE_SHEETS_RANGE
): { ok: true; range: string } | { ok: false; error: string } {
  const trimmed = rawRange?.trim() ?? '';
  if (!trimmed) {
    return { ok: true, range: fallbackDefault };
  }

  if (trimmed.length > 120 || /[\r\n<>`;]/.test(trimmed)) {
    return {
      ok: false,
      error: 'Intervalo (range) inválido. Exemplo válido: Agrupamentos!A1:AF1000',
    };
  }

  const bangIdx = trimmed.lastIndexOf('!');
  if (bangIdx !== -1) {
    const sheetPart = trimmed.slice(0, bangIdx).trim();
    const cellPart = trimmed.slice(bangIdx + 1).trim();
    if (!sheetPart || !/^[A-Za-z]+[0-9]*:[A-Za-z]+[0-9]*$/.test(cellPart)) {
      return {
        ok: false,
        error:
          'Formato de range inválido. Use o formato Aba!A1:AF1000 ou apenas A1:AF1000.',
      };
    }
    return { ok: true, range: `${sheetPart}!${cellPart}` };
  }

  if (/^[A-Za-z]+[0-9]*:[A-Za-z]+[0-9]*$/.test(trimmed)) {
    return { ok: true, range: trimmed };
  }

  return {
    ok: false,
    error:
      'Formato de range inválido. Informe as células no formato Aba!A1:AF1000 ou A1:AF1000.',
  };
}

export function resolveDefaultSheetsRange(
  envRange?: string | null
): string {
  const trimmed = envRange?.trim() ?? '';
  if (!trimmed) return DEFAULT_GOOGLE_SHEETS_RANGE;
  const normalized = normalizeSheetRange(trimmed, DEFAULT_GOOGLE_SHEETS_RANGE);
  return normalized.ok ? normalized.range : DEFAULT_GOOGLE_SHEETS_RANGE;
}

export function extractCellCoordinatesFromRange(range: string): string {
  const bangIdx = range.lastIndexOf('!');
  if (bangIdx !== -1) {
    const cells = range.slice(bangIdx + 1).trim();
    if (cells) return cells;
  }
  if (/^[A-Za-z]+[0-9]*:[A-Za-z]+[0-9]*$/.test(range.trim())) {
    return range.trim();
  }
  return DEFAULT_GOOGLE_SHEETS_CELLS;
}

export function isDefaultSheetTabRange(range: string): boolean {
  const bangIdx = range.lastIndexOf('!');
  if (bangIdx === -1) return true;
  const tab = range
    .slice(0, bangIdx)
    .trim()
    .replace(/^'(.*)'$/, '$1')
    .toLowerCase();
  return tab === 'sheet1';
}

export function buildQuotedTabRange(
  tabName: string,
  cellCoordinates: string
): string {
  const escapedTab = tabName.replace(/'/g, "''");
  return `'${escapedTab}'!${cellCoordinates}`;
}

export function buildSpreadsheetUrl(spreadsheetId: string): string {
  return `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
}
