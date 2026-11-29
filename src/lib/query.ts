import { DEFAULT_RETRY_CONFIG, PAYLOAD_LIMITS, REQUEST_TIMEOUT } from "./config";
import { API_URL } from "./const";
import { createErrorResponse } from "./errorHandler";
import { checkCombinedRateLimit } from "./rateLimit";
import { isRetryableError, retryWithBackoff } from "./retryLogic";
import { Config, createStandardResponse, RequestParams, ResponseParams } from "./types";

/**
 * Normalize language code to ensure compatibility with DeepL API
 * Accepts both lowercase and uppercase input, always returns uppercase
 * @param langCode - Language code to normalize
 * @returns Normalized language code in uppercase format for DeepL API
 * @private
 */
export function normalizeLanguageCode(langCode: string): string {
  if (!langCode || langCode.toLowerCase() === "auto") {
    return "auto";
  }

  const normalized = langCode.toLowerCase();

  // Map common language variations to DeepL-supported codes
  const languageMap: Record<string, string> = {
    chinese: "ZH",
    english: "EN",
    spanish: "ES",
    french: "FR",
    german: "DE",
    italian: "IT",
    japanese: "JA",
    portuguese: "PT",
    russian: "RU",
    dutch: "NL",
    polish: "PL",
    swedish: "SV",
    danish: "DA",
    norwegian: "NB",
    finnish: "FI",
    czech: "CS",
    slovak: "SK",
    slovenian: "SL",
    estonian: "ET",
    latvian: "LV",
    lithuanian: "LT",
    hungarian: "HU",
    romanian: "RO",
    bulgarian: "BG",
    greek: "EL",
    turkish: "TR",
    ukrainian: "UK",
    korean: "KO",
    indonesian: "ID",
  };

  // Check if it's a mapped language name
  if (Object.prototype.hasOwnProperty.call(languageMap, normalized)) {
    return languageMap[normalized]; // Return uppercase for DeepL API
  }

  // Convert to uppercase for DeepL API
  return normalized.toUpperCase();
}

const regionalLanguages: Readonly<Record<string, string>> = {
  "en-us": "en-US",
  "en-gb": "en-GB",
  "pt-br": "pt-BR",
  "pt-pt": "pt-PT",
  "zh-cn": "zh-Hans",
  "zh-hans": "zh-Hans",
  "zh-tw": "zh-Hant",
  "zh-hant": "zh-Hant",
};

function toUpstreamLanguage(langCode: string): string {
  const code = normalizeLanguageCode(langCode).toLowerCase();
  return Object.prototype.hasOwnProperty.call(regionalLanguages, code)
    ? regionalLanguages[code]
    : code.split("-")[0];
}

export function buildRequestBody(data: RequestParams): string {
  if (typeof data?.text !== "string" || !data.text.trim()) {
    throw new Error("Invalid request parameters: text is required");
  }

  if (data.text.length > PAYLOAD_LIMITS.MAX_TEXT_LENGTH) {
    throw new Error(`Text too long. Maximum length is ${PAYLOAD_LIMITS.MAX_TEXT_LENGTH} characters.`);
  }

  const source = toUpstreamLanguage(data.source_lang || "auto");
  const target = toUpstreamLanguage(data.target_lang || "en");
  if (target === "auto") {
    throw new Error("The target language cannot be auto-detected");
  }

  const body = JSON.stringify({
    text: [data.text],
    source_lang: source === "auto" ? undefined : source,
    target_lang: target,
  });
  if (new TextEncoder().encode(body).length > PAYLOAD_LIMITS.MAX_REQUEST_SIZE) {
    throw new Error("Request payload too large");
  }

  return body;
}

type TranslationPayload = {
  translations?: Array<{ text?: unknown; detected_source_language?: unknown }>;
};

export async function query(
  params: RequestParams,
  config?: Config & { env?: Env }
): Promise<ResponseParams> {
  let body: string;
  try {
    body = buildRequestBody(params);
  } catch {
    return createStandardResponse(400, null);
  }

  const endpoint = config?.proxyEndpoint ?? API_URL;
  try {
    if (config?.env) {
      const rateLimit = await checkCombinedRateLimit(
        config.clientIP || "unknown",
        config.proxyEndpoint ?? "",
        config.env
      );
      if (!rateLimit.allowed) {
        return createStandardResponse(429, null);
      }
    }

    // Respect an upstream 429 without retrying the request through another endpoint.
    return await retryWithBackoff(async () => {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT);
      try {
        const response = await fetch(endpoint, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: "None",
            ...config?.customHeader,
          },
          body,
          signal: controller.signal,
        });

        if (!response.ok) {
          throw Object.assign(new Error(`DeepL returned HTTP ${response.status}`), {
            status: response.status,
          });
        }

        const payload = (await response.json().catch((error) => {
          if (controller.signal.aborted) throw error;
          return null;
        })) as TranslationPayload | null;
        const translation = payload?.translations?.[0];
        if (typeof translation?.text !== "string" || !translation.text) {
          throw Object.assign(new Error("Invalid translation response from DeepL"), {
            status: 502,
          });
        }

        const detectedLanguage = translation.detected_source_language;
        return createStandardResponse(
          200,
          translation.text,
          undefined,
          typeof detectedLanguage === "string" ? detectedLanguage : params.source_lang,
          normalizeLanguageCode(params.target_lang || "en")
        );
      } catch (error) {
        if (controller.signal.aborted || (error instanceof Error && error.name === "AbortError")) {
          throw Object.assign(new Error("DeepL request timed out"), { status: 408 });
        }
        throw error;
      } finally {
        clearTimeout(timeout);
      }
    }, {
      ...DEFAULT_RETRY_CONFIG,
      isRetryable: (error) => error?.status !== 429 && isRetryableError(error),
    });
  } catch (error) {
    return createErrorResponse(error, { endpoint }).response;
  }
}
