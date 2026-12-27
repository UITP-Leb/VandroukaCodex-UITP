import crypto from "node:crypto";
import { openRouterEndpoint } from "../openRouterEndpoint.js";

export const EMBEDDING_DIM = 1536;
const DEFAULT_BATCH_SIZE = 32;
const MAX_BATCH_SIZE = 128;

type EmbeddingLimits = { attemptMs: number; totalMs: number };
/** A question waits for the vector: without it the word search still answers. */
const QUESTION_LIMITS: EmbeddingLimits = { attemptMs: 3_000, totalMs: 3_000 };
const INDEX_LIMITS: EmbeddingLimits = { attemptMs: 20_000, totalMs: 62_000 };

export function contentHash(text: string): string {
  return crypto.createHash("sha256").update(text).digest("hex");
}

function getEmbeddingConfig(): { url: string; apiKey: string; model: string } | null {
  const openRouterKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!openRouterKey) return null;
  return {
    url: openRouterEndpoint("embeddings"),
    apiKey: openRouterKey,
    model: process.env.RAG_EMBEDDING_MODEL?.trim() || "openai/text-embedding-3-small",
  };
}

export function isEmbeddingConfigured(): boolean {
  return getEmbeddingConfig() !== null;
}

export function embeddingBatchSize(): number {
  const configured = Number(process.env.RAG_EMBEDDING_BATCH_SIZE ?? DEFAULT_BATCH_SIZE);
  if (!Number.isFinite(configured)) return DEFAULT_BATCH_SIZE;
  return Math.min(Math.max(Math.trunc(configured), 1), MAX_BATCH_SIZE);
}

function normalizeInput(text: string): string {
  return text.trim().slice(0, 8000);
}

/** Vectors of the texts, `null` where the provider gave none. A provider failure never throws. */
async function requestEmbeddings(inputs: string[], limits: EmbeddingLimits): Promise<Array<number[] | null>> {
  const config = getEmbeddingConfig();
  if (!config || inputs.length === 0) return inputs.map(() => null);

  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${config.apiKey}`,
    "HTTP-Referer": process.env.FRONTEND_URL ?? "http://localhost:3000",
    "X-Title": "Vandrouka RAG",
  };

  const maxAttempts = 3;
  const deadline = Date.now() + limits.totalMs;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    let repeat = true;
    try {
      const res = await fetch(config.url, {
        method: "POST",
        headers,
        body: JSON.stringify({
          model: config.model,
          input: inputs,
          provider: {
            allow_fallbacks: true,
            data_collection: "deny",
          },
        }),
        signal: AbortSignal.timeout(Math.max(1, Math.min(limits.attemptMs, deadline - Date.now()))),
      });

      if (res.ok) {
        const data = (await res.json()) as {
          data?: Array<{ embedding?: number[]; index?: number }>;
        };
        const output: Array<number[] | null> = inputs.map(() => null);
        for (let position = 0; position < (data.data?.length ?? 0); position += 1) {
          const item = data.data?.[position];
          const index = Number.isInteger(item?.index) ? Number(item?.index) : position;
          const vector = item?.embedding;
          if (index >= 0 && index < output.length && vector?.length === EMBEDDING_DIM) {
            output[index] = vector;
          }
        }
        const invalid = output.filter((vector) => !vector).length;
        if (invalid > 0) {
          console.warn(`[rag] embedding response missing/invalid vectors: ${invalid}/${inputs.length}`);
        }
        return output;
      }

      const err = await res.text();
      console.warn(`[rag] embedding API error attempt=${attempt}/${maxAttempts}:`, res.status, err.slice(0, 240));
      repeat = res.status === 429 || res.status >= 500;
    } catch (error) {
      console.warn(`[rag] embedding request failed attempt=${attempt}/${maxAttempts}:`, error instanceof Error ? error.message : error);
    }

    const pause = 400 * 2 ** (attempt - 1);
    if (!repeat || Date.now() + pause >= deadline) break;
    if (attempt < maxAttempts) await new Promise((resolve) => setTimeout(resolve, pause));
  }

  return inputs.map(() => null);
}

export async function embedTexts(texts: string[], limits: EmbeddingLimits = INDEX_LIMITS): Promise<Array<number[] | null>> {
  if (!texts.length) return [];
  const normalized = texts.map(normalizeInput);
  const results: Array<number[] | null> = normalized.map(() => null);
  const nonEmptyIndexes = normalized
    .map((text, index) => ({ text, index }))
    .filter((item) => item.text.length > 0);

  const batchSize = embeddingBatchSize();
  for (let start = 0; start < nonEmptyIndexes.length; start += batchSize) {
    const batch = nonEmptyIndexes.slice(start, start + batchSize);
    const vectors = await requestEmbeddings(batch.map((item) => item.text), limits);
    batch.forEach((item, index) => {
      results[item.index] = vectors[index] ?? null;
    });
  }

  return results;
}

/** The vector of a question. */
export async function embedText(text: string): Promise<number[] | null> {
  return (await embedTexts([text], QUESTION_LIMITS))[0] ?? null;
}

export function vectorLiteral(values: number[]): string {
  return `[${values.join(",")}]`;
}
