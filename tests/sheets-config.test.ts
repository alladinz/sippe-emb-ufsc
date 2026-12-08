import { describe, it, expect } from 'vitest';
import {
  ALLOWED_SYSTEM_SETTING_KEYS,
  DEFAULT_GOOGLE_SHEETS_CELLS,
  DEFAULT_GOOGLE_SHEETS_RANGE,
  SYSTEM_SETTING_KEYS,
  buildQuotedTabRange,
  buildSpreadsheetUrl,
  extractCellCoordinatesFromRange,
  extractSpreadsheetId,
  isDefaultSheetTabRange,
  normalizeSheetRange,
  resolveDefaultSheetsRange,
} from '@/lib/sheets/sheetsConfig';
import {
  buildChefOverviewHref,
  collectAvailableSemesterNames,
} from '@/lib/chef/overviewFilters';

describe('Google Sheets Configuration Helpers', () => {
  const sampleId = '1BxiMVs0XRA5nFMdKvBdBZjgmUUqptlbs74OgvE2upms';

  describe('extractSpreadsheetId', () => {
    it('extracts ID from standard Google Sheets URLs with query and hash', () => {
      expect(
        extractSpreadsheetId(
          `https://docs.google.com/spreadsheets/d/${sampleId}/edit?gid=123#gid=123`
        )
      ).toEqual({ ok: true, id: sampleId });
    });

    it('extracts ID from multi-account Google Sheets URLs (/u/N/d/...)', () => {
      expect(
        extractSpreadsheetId(
          `https://docs.google.com/spreadsheets/u/0/d/${sampleId}/edit`
        )
      ).toEqual({ ok: true, id: sampleId });

      expect(
        extractSpreadsheetId(
          `https://docs.google.com/spreadsheets/u/2/d/${sampleId}`
        )
      ).toEqual({ ok: true, id: sampleId });
    });

    it('extracts ID when protocol is omitted from docs.google.com URL', () => {
      expect(
        extractSpreadsheetId(
          `  docs.google.com/spreadsheets/d/${sampleId}/edit  `
        )
      ).toEqual({ ok: true, id: sampleId });
    });

    it('accepts raw alphanumeric spreadsheet IDs with underscores and hyphens', () => {
      const idWithSymbols = '1abc_DEF-234567890_xyz';
      expect(extractSpreadsheetId(`  ${idWithSymbols}  `)).toEqual({
        ok: true,
        id: idWithSymbols,
      });
    });

    it('rejects empty, null, or undefined inputs', () => {
      expect(extractSpreadsheetId('')).toMatchObject({ ok: false });
      expect(extractSpreadsheetId('   ')).toMatchObject({ ok: false });
      expect(extractSpreadsheetId(null)).toMatchObject({ ok: false });
      expect(extractSpreadsheetId(undefined)).toMatchObject({ ok: false });
    });

    it('rejects non-Google URLs and invalid Google URLs', () => {
      expect(
        extractSpreadsheetId(
          `https://evil.example.com/spreadsheets/d/${sampleId}/edit`
        )
      ).toMatchObject({ ok: false });

      expect(
        extractSpreadsheetId(`https://docs.google.com/document/d/${sampleId}/edit`)
      ).toMatchObject({ ok: false });

      expect(
        extractSpreadsheetId('https://docs.google.com/spreadsheets/d/short/edit')
      ).toMatchObject({ ok: false });
    });

    it('rejects malformed raw IDs', () => {
      expect(extractSpreadsheetId('short-id')).toMatchObject({ ok: false });
      expect(extractSpreadsheetId('invalid/id?foo=bar')).toMatchObject({
        ok: false,
      });
    });
  });

  describe('normalizeSheetRange', () => {
    it('falls back to default range when input is empty or whitespace', () => {
      expect(normalizeSheetRange('')).toEqual({
        ok: true,
        range: DEFAULT_GOOGLE_SHEETS_RANGE,
      });
      expect(normalizeSheetRange('   ')).toEqual({
        ok: true,
        range: DEFAULT_GOOGLE_SHEETS_RANGE,
      });
      expect(normalizeSheetRange(null, 'Custom!A1:Z100')).toEqual({
        ok: true,
        range: 'Custom!A1:Z100',
      });
    });

    it('accepts cell-only ranges and tab+cell ranges', () => {
      expect(normalizeSheetRange('A1:AF500')).toEqual({
        ok: true,
        range: 'A1:AF500',
      });
      expect(normalizeSheetRange('Turmas!B2:AF500')).toEqual({
        ok: true,
        range: 'Turmas!B2:AF500',
      });
      expect(normalizeSheetRange('  Turmas ! A1:AF  ')).toEqual({
        ok: true,
        range: 'Turmas!A1:AF',
      });
      expect(normalizeSheetRange("'Página 1'!A1:AF500")).toEqual({
        ok: true,
        range: "'Página 1'!A1:AF500",
      });
    });

    it('rejects invalid formats, oversized ranges, and dangerous characters', () => {
      expect(normalizeSheetRange('!A1:AF500')).toMatchObject({ ok: false });
      expect(normalizeSheetRange('Sheet1!')).toMatchObject({ ok: false });
      expect(normalizeSheetRange('Sheet1!invalid')).toMatchObject({ ok: false });
      expect(normalizeSheetRange('Sheet1!A1:AF500;rm')).toMatchObject({
        ok: false,
      });
      expect(normalizeSheetRange('Sheet1!A1:AF500\nDROP')).toMatchObject({
        ok: false,
      });
      expect(normalizeSheetRange('<script>!A1:AF500')).toMatchObject({
        ok: false,
      });
      expect(normalizeSheetRange(`${'A'.repeat(120)}!A1:AF500`)).toMatchObject({
        ok: false,
      });
    });
  });

  describe('range helpers and URL builders', () => {
    it('extracts cell coordinates cleanly or returns default cells', () => {
      expect(extractCellCoordinatesFromRange('Sheet1!A1:AF500')).toBe(
        'A1:AF500'
      );
      expect(extractCellCoordinatesFromRange("'Página 1'!B2:Z100")).toBe(
        'B2:Z100'
      );
      expect(extractCellCoordinatesFromRange('C1:D20')).toBe('C1:D20');
      expect(extractCellCoordinatesFromRange('invalid')).toBe(
        DEFAULT_GOOGLE_SHEETS_CELLS
      );
    });

    it('detects whether range targets default Sheet1 or has no tab', () => {
      expect(isDefaultSheetTabRange('Sheet1!A1:AF500')).toBe(true);
      expect(isDefaultSheetTabRange('sheet1!A1:AF500')).toBe(true);
      expect(isDefaultSheetTabRange("'Sheet1'!A1:AF500")).toBe(true);
      expect(isDefaultSheetTabRange('A1:AF500')).toBe(true);
      expect(isDefaultSheetTabRange('Turmas!A1:AF500')).toBe(false);
      expect(isDefaultSheetTabRange("'Página 1'!A1:AF500")).toBe(false);
    });

    it('builds properly quoted tab ranges escaping single quotes', () => {
      expect(buildQuotedTabRange('Página 1', 'A1:AF500')).toBe(
        "'Página 1'!A1:AF500"
      );
      expect(buildQuotedTabRange("Semestre '2026'", 'A1:AF500')).toBe(
        "'Semestre ''2026'''!A1:AF500"
      );
    });

    it('builds standard Google Sheets edit URL from spreadsheet ID', () => {
      expect(buildSpreadsheetUrl(sampleId)).toBe(
        `https://docs.google.com/spreadsheets/d/${sampleId}/edit`
      );
    });
    it('uses Agrupamentos!A1:AF1000 as default and ignores legacy tab-only env strings', () => {
      expect(DEFAULT_GOOGLE_SHEETS_RANGE).toBe('Agrupamentos!A1:AF1000');
      expect(resolveDefaultSheetsRange(undefined)).toBe(
        'Agrupamentos!A1:AF1000'
      );
      expect(resolveDefaultSheetsRange("'Agrupamentos'")).toBe(
        'Agrupamentos!A1:AF1000'
      );
      expect(resolveDefaultSheetsRange('Turmas!A1:AF800')).toBe(
        'Turmas!A1:AF800'
      );
    });
  });

  describe('Chef Overview Semester Filter Helpers', () => {
    it('collects distinct semester names from plans sorted newest first', () => {
      const result = collectAvailableSemesterNames(
        [
          { semestreId: 'id-1', semester: '2026.2' },
          { semestreId: 'id-2', semester: '2027.1' },
          { semestreId: null, semester: '2027.1' },
          { semestreId: 'id-missing', semester: '2026.1' },
          { semestreId: null, semester: '   ' },
        ],
        [
          { id: 'id-1', name: '2026.2' },
          { id: 'id-2', name: '2027.1' },
          { id: 'id-empty', name: '2025.2' },
        ]
      );
      expect(result).toEqual(['2027.1', '2026.2', '2026.1']);
    });

    it('composes overview URLs preserving active filters while omitting empty values', () => {
      expect(
        buildChefOverviewHref({
          course: 'engenharia-aeroespacial',
          status: 'draft',
          semester: '2027.1',
          search: 'EMB5001',
          limit: '20',
        })
      ).toBe(
        '/dashboard/chef?tab=overview&course=engenharia-aeroespacial&status=draft&semester=2027.1&search=EMB5001&limit=20'
      );

      expect(buildChefOverviewHref({})).toBe('/dashboard/chef?tab=overview');
    });
  });

  describe('ALLOWED_SYSTEM_SETTING_KEYS', () => {
    it('allows expected public configuration keys and excludes credentials', () => {
      expect(ALLOWED_SYSTEM_SETTING_KEYS).toContain(
        SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_SPREADSHEET_ID
      );
      expect(ALLOWED_SYSTEM_SETTING_KEYS).toContain(
        SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_RANGE
      );
      expect(ALLOWED_SYSTEM_SETTING_KEYS).toContain(
        SYSTEM_SETTING_KEYS.DEFAULT_FINAL_EVALUATION
      );
      expect(ALLOWED_SYSTEM_SETTING_KEYS).toContain(
        SYSTEM_SETTING_KEYS.DEFAULT_CRITERIOS_AVALIACAO_PROGRAMA
      );
      expect(ALLOWED_SYSTEM_SETTING_KEYS).not.toContain('GOOGLE_PRIVATE_KEY');
      expect(ALLOWED_SYSTEM_SETTING_KEYS).not.toContain(
        'GOOGLE_SERVICE_ACCOUNT_EMAIL'
      );
    });
  });
});
