// The only module that knows the Azure AI Language SDK.
import {
  AzureKeyCredential,
  TextAnalysisClient,
  type TextAnalysisClientOptions,
} from "@azure/ai-language-text";

import { config } from "../config/env";
import type { PiiConfig } from "../config/pii";
import { AppError } from "../utils/AppError";
import { logger } from "../utils/logger";
import { describeError } from "../utils/safeError";
import {
  MAX_CHARACTERS,
  reconcileDetections,
  splitIntoWindows,
  type PiiWindow,
  type WindowDetection,
} from "./piiChunking";

// The default of the installed SDK, pinned so an upgrade cannot change it.
const API_VERSION = "2023-04-01";
const TIMEOUT_MS = 10_000;

export type PiiCategory = "email" | "phone" | "card" | "bank" | "government";

// The only entity types requested from Azure. Government identifiers are per
// country there: US, UK, EU and India are covered.
const AZURE_CATEGORIES: Record<PiiCategory, string[]> = {
  email: ["Email"],
  phone: ["PhoneNumber"],
  card: ["CreditCardNumber", "EUDebitCardNumber"],
  bank: [
    "ABARoutingNumber",
    "InternationalBankingAccountNumber",
    "SWIFTCode",
    "USBankAccountNumber",
  ],
  government: [
    "USSocialSecurityNumber",
    "USIndividualTaxpayerIdentification",
    "USDriversLicenseNumber",
    "USUKPassportNumber",
    "UKNationalInsuranceNumber",
    "UKUniqueTaxpayerNumber",
    "UKDriversLicenseNumber",
    "EUSocialSecurityNumber",
    "EUNationalIdentificationNumber",
    "EUTaxIdentificationNumber",
    "EUDriversLicenseNumber",
    "EUPassportNumber",
    "INPermanentAccount",
    "INUniqueIdentificationNumber",
  ],
};

const CATEGORY_BY_AZURE_NAME = new Map(
  Object.entries(AZURE_CATEGORIES).flatMap(([category, names]) =>
    names.map((name) => [name, category as PiiCategory] as const),
  ),
);

// Without the matched text, so an entity is safe to log.
export interface PiiEntity {
  category: PiiCategory;
  // UTF-16 positions, usable with String.prototype.slice.
  offset: number;
  length: number;
  confidenceScore: number;
}

export interface PiiResult {
  entities: PiiEntity[];
  // Only in "redact" mode, for a text sent in one call. The input is never
  // echoed back.
  redactedText?: string;
}

export type PiiErrorKind =
  | "configuration"
  | "invalid_request"
  | "rate_limit"
  | "timeout"
  | "unavailable"
  | "document"
  | "unexpected";

const HTTP_STATUS: Record<PiiErrorKind, number> = {
  configuration: 503,
  invalid_request: 502,
  rate_limit: 503,
  timeout: 504,
  unavailable: 503,
  document: 502,
  unexpected: 502,
};

// Carries no cause and no provider message: both can quote the input.
export class PiiServiceError extends AppError {
  constructor(
    public readonly kind: PiiErrorKind,
    message = "PII detection failed.",
    statusCode = HTTP_STATUS[kind],
  ) {
    super(message, statusCode, true, "PII_REDACTION_FAILED");
    this.name = "PiiServiceError";
  }
}

function errorKind(error: unknown, timedOut: boolean): PiiErrorKind {
  const { statusCode, code } = (error ?? {}) as {
    statusCode?: number;
    code?: string;
  };

  if (timedOut || statusCode === 408) return "timeout";
  // 404 means the endpoint does not point at a Language resource.
  if (statusCode === 401 || statusCode === 403 || statusCode === 404) {
    return "configuration";
  }
  if (statusCode === 429) return "rate_limit";
  if (statusCode !== undefined && statusCode >= 500) return "unavailable";
  if (statusCode !== undefined && statusCode >= 400) return "invalid_request";
  // The request never got a response.
  if (code === "REQUEST_SEND_ERROR") return "unavailable";
  return "unexpected";
}

export function createPiiService(
  settings: PiiConfig,
  clientOptions: TextAnalysisClientOptions = {},
) {
  const client =
    settings.mode === "off"
      ? undefined
      : new TextAnalysisClient(
          settings.endpoint,
          new AzureKeyCredential(settings.key),
          { ...clientOptions, serviceVersion: API_VERSION },
        );

  // One Azure call. Throws unless the whole window was analysed. Offsets in the
  // result are relative to the window.
  async function analyzeWindow(
    { text }: PiiWindow,
    abortSignal: AbortSignal,
    // Only the code of a document error: the message can quote the input.
    onDocumentCode: (code: string | undefined) => void,
  ) {
    const [result] = await client!.analyze(
      "PiiEntityRecognition",
      [{ id: "1", text, language: "en" }],
      {
        categoriesFilter: Object.values(AZURE_CATEGORIES).flat(),
        // Otherwise Azure keeps the input for troubleshooting.
        disableServiceLogs: true,
        // Makes offsets match JavaScript string positions.
        stringIndexType: "Utf16CodeUnit",
        abortSignal,
      },
    );

    if (!result) throw new PiiServiceError("unexpected");

    if (result.error !== undefined) {
      onDocumentCode(result.error.code);
      throw new PiiServiceError("document");
    }

    // A warning means part of the text may not have been analysed.
    if (settings.mode === "redact" && result.warnings?.length) {
      onDocumentCode(result.warnings[0]?.code);
      throw new PiiServiceError("document");
    }

    const entities = result.entities.map((entity) => {
      const category = CATEGORY_BY_AZURE_NAME.get(entity.category);

      // Not asked for, so the response cannot be trusted to be complete.
      if (!category) throw new PiiServiceError("unexpected");

      // Redacting by a position that does not hold the entity would leave
      // the value in place.
      if (
        settings.mode === "redact" &&
        (!Number.isInteger(entity.offset) ||
          entity.offset < 0 ||
          entity.length <= 0 ||
          entity.length !== entity.text.length ||
          text.slice(entity.offset, entity.offset + entity.length) !==
            entity.text)
      ) {
        throw new PiiServiceError("unexpected");
      }

      return {
        category,
        offset: entity.offset,
        length: entity.length,
        confidenceScore: entity.confidenceScore,
      };
    });

    return { entities, redactedText: result.redactedText };
  }

  // Throws rather than returning unchecked text when detection fails. In redact
  // mode a long text is checked in overlapping windows, one call at a time.
  // `deadline` limits all the calls that share it.
  async function processText(
    text: string,
    requestId?: string,
    deadline?: AbortSignal,
  ): Promise<PiiResult> {
    if (!client || !text.trim()) return { entities: [] };

    if (settings.mode !== "redact" && text.length > MAX_CHARACTERS) {
      logger
        .child({ requestId })
        .warn(
          { kind: "invalid_request", textLength: text.length },
          "[PII] Text exceeds the detection limit",
        );

      throw new PiiServiceError(
        "invalid_request",
        "Text is too long for PII detection.",
        413,
      );
    }

    const requestLogger = logger.child({ requestId });
    const startTime = Date.now();
    const windows = splitIntoWindows(text);

    let abortSignal: AbortSignal | undefined;
    let documentCode: string | undefined;

    try {
      const detections: WindowDetection[] = [];
      let redactedText: string | undefined;

      for (const window of windows) {
        // Nothing to find, and Azure rejects a blank document.
        if (!window.text.trim()) continue;

        if (deadline?.aborted) throw new PiiServiceError("timeout");

        const callTimeout = AbortSignal.timeout(TIMEOUT_MS);
        abortSignal = deadline
          ? AbortSignal.any([deadline, callTimeout])
          : callTimeout;

        const result = await analyzeWindow(window, abortSignal, (code) => {
          documentCode = code;
        });

        redactedText = result.redactedText;

        for (const entity of result.entities) {
          detections.push({
            window,
            entity: { ...entity, offset: window.start + entity.offset },
          });
        }
      }

      const entities = reconcileDetections(detections, text.length);

      // Something found next to a cut was not confirmed by another window.
      if (!entities) throw new PiiServiceError("unexpected");

      requestLogger.info(
        {
          entityCount: entities.length,
          windowCount: windows.length,
          durationMs: Date.now() - startTime,
        },
        "[PII] Detection completed",
      );

      // Azure's redacted text covers one window, so it is dropped for more.
      return settings.mode === "redact" &&
        windows.length === 1 &&
        redactedText !== undefined
        ? { entities, redactedText }
        : { entities };
    } catch (error) {
      const failure =
        error instanceof PiiServiceError
          ? error
          : new PiiServiceError(
              errorKind(error, abortSignal?.aborted ?? false),
            );

      requestLogger.error(
        {
          ...describeError(error),
          kind: failure.kind,
          ...(documentCode && { code: documentCode }),
        },
        "[PII] Detection failed",
      );

      throw failure;
    }
  }

  return { processText };
}

export const piiService = createPiiService(config.pii);
