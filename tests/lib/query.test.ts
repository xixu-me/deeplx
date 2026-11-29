/**
 * Tests for query module - core translation functionality
 */

import {
  buildRequestBody,
  normalizeLanguageCode,
  query,
} from "../../src/lib/query";

describe("Query Module", () => {
  let mockFetch: jest.MockedFunction<typeof fetch>;

  beforeEach(() => {
    mockFetch = jest.fn();
    global.fetch = mockFetch;
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("normalizeLanguageCode", () => {
    it("should normalize language codes to uppercase", () => {
      expect(normalizeLanguageCode("en")).toBe("EN");
      expect(normalizeLanguageCode("zh")).toBe("ZH");
      expect(normalizeLanguageCode("auto")).toBe("auto");
    });

    it("should handle language name mappings", () => {
      expect(normalizeLanguageCode("english")).toBe("EN");
      expect(normalizeLanguageCode("chinese")).toBe("ZH");
      expect(normalizeLanguageCode("spanish")).toBe("ES");
    });

    it("should handle edge cases", () => {
      expect(normalizeLanguageCode("")).toBe("auto");
      expect(normalizeLanguageCode("AUTO")).toBe("auto");
      expect(normalizeLanguageCode("unknown")).toBe("UNKNOWN");
    });
  });

  describe("buildRequestBody", () => {
    it("should build valid request body", () => {
      const params = {
        text: "Hello world",
        source_lang: "en",
        target_lang: "zh",
      };

      const body = buildRequestBody(params);
      const parsed = JSON.parse(body);

      expect(parsed).toEqual({ text: ["Hello world"], source_lang: "en", target_lang: "zh" });
    });

    it.each([
      ["RU-RU", "ru"],
      ["EN-GB", "en-GB"],
      ["pt-br", "pt-BR"],
      ["zh-Hans", "zh-Hans"],
      ["zh-TW", "zh-Hant"],
    ])("normalizes a target of %s to %s without sending auto source", (target_lang, expected) => {
      const body = buildRequestBody({ text: "Hello", source_lang: "AUTO", target_lang });
      expect(JSON.parse(body)).toEqual({ text: ["Hello"], target_lang: expected });
    });

    it("should throw error for invalid parameters", () => {
      expect(() => buildRequestBody({} as any)).toThrow();
      expect(() => buildRequestBody({ text: "" } as any)).toThrow();
      expect(() => buildRequestBody({ text: "   " } as any)).toThrow();
    });

    it("should handle text length limits", () => {
      const longText = "a".repeat(10000);
      expect(() =>
        buildRequestBody({
          text: longText,
          source_lang: "en",
          target_lang: "zh",
        })
      ).toThrow(/Text too long/);
    });
  });

  describe("query function", () => {
    it("should return error for missing text", async () => {
      const result = await query({} as any);
      expect(result).toBeValidErrorResponse();
      expect(result.code).toBe(400);
    });

    it("should handle successful translation", async () => {
      const mockResponse = {
        translations: [{ text: "你好世界", detected_source_language: "en" }],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      } as any);

      const result = await query({
        text: "Hello world",
        source_lang: "en",
        target_lang: "zh",
      });

      expect(result).toBeValidTranslationResponse();
      expect(result.code).toBe(200);
      expect(result.data).toBe("你好世界");
      expect(result.source_lang).toBe("EN");
      expect(mockFetch).toHaveBeenCalledWith(
        "https://oneshot-free.www.deepl.com/v1/translate",
        expect.objectContaining({
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "None" },
        })
      );
    });

    it("does not retry an upstream rate limit", async () => {
      mockFetch.mockResolvedValueOnce(new Response(null, { status: 429 }));
      const result = await query({ text: "Hello", source_lang: "auto", target_lang: "de" });
      expect(result.code).toBe(429);
      expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    it("rejects the old JSON-RPC upgrade response instead of caching it as a translation", async () => {
      mockFetch.mockImplementation(async () => Response.json({
        result: { texts: [{ text: "You're using an older version of DeepL." }] },
      }));
      const result = await query({ text: "Hello", source_lang: "auto", target_lang: "de" });
      expect(result.code).toBe(502);
      expect(result.data).toBeNull();
    });

    it("should handle network errors", async () => {
      mockFetch.mockRejectedValueOnce(new Error("Network error"));

      const result = await query({
        text: "Hello world",
        source_lang: "en",
        target_lang: "zh",
      });

      expect(result).toBeValidErrorResponse();
    });

    it("should handle timeout errors", async () => {
      const timeoutError = new Error("Request timed out");
      timeoutError.name = "AbortError";
      mockFetch.mockRejectedValueOnce(timeoutError);

      const result = await query({
        text: "Hello world",
        source_lang: "en",
        target_lang: "zh",
      });

      expect(result).toBeValidErrorResponse();
    });

    it("should use proxy when provided", async () => {
      const mockResponse = {
        translations: [{ text: "你好世界", detected_source_language: "en" }],
      };

      mockFetch.mockResolvedValueOnce({
        ok: true,
        json: () => Promise.resolve(mockResponse),
      } as any);

      await query(
        {
          text: "Hello world",
          source_lang: "en",
          target_lang: "zh",
        },
        {
          proxyEndpoint: "https://custom-proxy.com/api",
        }
      );

      expect(mockFetch).toHaveBeenCalledWith(
        "https://custom-proxy.com/api",
        expect.any(Object)
      );
    });
  });
});
