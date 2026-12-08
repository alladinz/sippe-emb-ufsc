import { google } from 'googleapis';
import { inArray } from 'drizzle-orm';
import { db } from '@/db';
import { systemSettings } from '@/db/schema';
import {
  SYSTEM_SETTING_KEYS,
  DEFAULT_GOOGLE_SHEETS_RANGE,
  extractSpreadsheetId,
  normalizeSheetRange,
  extractCellCoordinatesFromRange,
  isDefaultSheetTabRange,
  buildQuotedTabRange,
} from '@/lib/sheets/sheetsConfig';

/**
 * GOOGLE CLOUD SETUP INSTRUCTIONS:
 * 1. Go to https://console.cloud.google.com
 * 2. Create a new project or select the existing one
 * 3. Enable the "Google Sheets API" in APIs & Services
 * 4. Go to "Credentials" -> "Create Credentials" -> "Service Account"
 * 5. Name it "sippe-sheets-reader", role: Viewer
 * 6. After creation, go to the service account -> Keys -> Add Key -> JSON -> Download the JSON file
 * 7. Share the Google Sheets spreadsheet with the service account email (found in the JSON or dashboard)
 * 8. Copy the client_email and private_key values into your .env file
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let auth: any = null;

function getAuth() {
  if (auth) return auth;

  const privateKey = process.env.GOOGLE_PRIVATE_KEY
    ? process.env.GOOGLE_PRIVATE_KEY.split(String.raw`\n`)
        .join('\n')
        .replace(/"/g, '')
    : undefined;

  const clientEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;

  if (!clientEmail || !privateKey) {
    throw new Error(
      'Google Sheets credentials are not configured in the environment.'
    );
  }

  auth = google.auth.fromJSON({
    client_email: clientEmail,
    private_key: privateKey,
  });
  auth.scopes = ['https://www.googleapis.com/auth/spreadsheets.readonly'];

  return auth;
}

export async function resolveGoogleSheetsConfig(): Promise<{
  spreadsheetId: string;
  range: string;
}> {
  const settings = await db.query.systemSettings.findMany({
    where: inArray(systemSettings.key, [
      SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_SPREADSHEET_ID,
      SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_RANGE,
    ]),
  });

  const dbIdRaw = settings.find(
    (s) => s.key === SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_SPREADSHEET_ID
  )?.value;
  const dbRangeRaw = settings.find(
    (s) => s.key === SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_RANGE
  )?.value;

  const envIdRaw = process.env.GOOGLE_SHEETS_SPREADSHEET_ID;
  const defaultRange =
    process.env.GOOGLE_SHEETS_RANGE || DEFAULT_GOOGLE_SHEETS_RANGE;

  const rawId = dbIdRaw?.trim() || envIdRaw?.trim() || '';
  const extracted = rawId ? extractSpreadsheetId(rawId) : null;

  const rangeRes = normalizeSheetRange(dbRangeRaw, defaultRange);

  return {
    spreadsheetId: extracted && extracted.ok ? extracted.id : '',
    range: rangeRes.ok ? rangeRes.range : defaultRange,
  };
}

export async function fetchSheetData(): Promise<string[][]> {
  const { spreadsheetId, range } = await resolveGoogleSheetsConfig();

  if (!spreadsheetId) {
    throw new Error(
      'Planilha Google Sheets não configurada. Cole o link ou ID na configuração da importação.'
    );
  }

  const authClient = getAuth();
  const sheets = google.sheets({ version: 'v4', auth: authClient });

  try {
    const response = await sheets.spreadsheets.values.get({
      spreadsheetId,
      range,
    });
    return response.data.values ?? [];
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const errorCode = (error as any)?.code ?? (error as any)?.response?.status;

    // Fallback automatically to the first sheet tab when default 'Sheet1!...' or tab-less range is used
    if (
      errorCode === 400 &&
      errorMessage.toLowerCase().includes('unable to parse range')
    ) {
      try {
        const meta = await sheets.spreadsheets.get({
          spreadsheetId,
          fields: 'sheets.properties.title',
        });
        const availableTabs = (meta.data.sheets ?? [])
          .map((s) => s.properties?.title)
          .filter((t): t is string => Boolean(t));

        if (availableTabs.length > 0 && isDefaultSheetTabRange(range)) {
          const cellCoords = extractCellCoordinatesFromRange(range);
          const autoRange = buildQuotedTabRange(availableTabs[0], cellCoords);
          const retry = await sheets.spreadsheets.values.get({
            spreadsheetId,
            range: autoRange,
          });
          return retry.data.values ?? [];
        }

        if (availableTabs.length > 0) {
          throw new Error(
            `Aba não encontrada na planilha para o intervalo "${range}". Abas disponíveis: ${availableTabs.join(', ')}.`
          );
        }
      } catch (metaError) {
        if (
          metaError instanceof Error &&
          metaError.message.includes('Aba não encontrada')
        ) {
          throw metaError;
        }
      }
      throw new Error(
        `Intervalo "${range}" inválido para esta planilha. Verifique o nome da aba e o range.`
      );
    }

    console.error('Error fetching data from Google Sheets:', errorMessage);

    if (errorCode === 403) {
      const saEmail = process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL;
      throw new Error(
        saEmail
          ? `Permissão negada: compartilhe a planilha como Leitor com ${saEmail}.`
          : 'Permissão negada: verifique se a planilha foi compartilhada com o e-mail da conta de serviço.'
      );
    }
    if (errorCode === 404) {
      throw new Error(
        'Planilha não encontrada: verifique se o link/ID da planilha está correto.'
      );
    }
    throw new Error(errorMessage || 'Erro ao acessar o Google Sheets');
  }
}
