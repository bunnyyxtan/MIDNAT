import { describe, expect, it } from "vitest";
import {
  runIntelligenceAgent,
  type DeterministicFactPack,
  type FactTool,
  type ModelGateway,
} from "./agent";

const pack: DeterministicFactPack = {
  facts: { symbol: "AAPL", mark: 100, referenceState: "LIVE" },
  authority: { allowedNumbers: [100], bannedSymbols: ["TSLA"] },
  fields: [
    {
      name: "summary",
      required: true,
      maxChars: 120,
      maxSentences: 2,
    },
  ],
  fallback: { summary: "AAPL mark is 100." },
  snapshot: {
    generatedAt: 1_000,
    dataThrough: 999,
    markAtAnalysis: 100,
    driftThresholdBps: 25,
    referenceState: "LIVE",
    referenceSourceKind: "EQUITY_SESSION",
    quality: "GOOD",
    sentinel: "NORMAL",
    regime: "NORMAL",
    effectiveMaxLeverage: 5,
    canOpen: true,
  },
  live: {
    markPrice: 100,
    referenceState: "LIVE",
    referenceSourceKind: "EQUITY_SESSION",
    quality: "GOOD",
    sentinel: "NORMAL",
    regime: "NORMAL",
    effectiveMaxLeverage: 5,
    canOpen: true,
  },
};

const tool: FactTool<string> = {
  name: "market-facts",
  version: "1.0.0",
  async read() {
    return pack;
  },
};

const gateway = (text: string): ModelGateway => ({
  id: "test-gateway",
  async generate({ model }) {
    return { model, text };
  },
});

describe("public intelligence agent", () => {
  it("runs deterministically without a provider or key", async () => {
    const answer = await runIntelligenceAgent({
      question: "What is the mark?",
      tool,
      input: "AAPL",
      nowSec: 1_010,
    });
    expect(answer.source).toBe("DETERMINISTIC");
    expect(answer.provenance.fallbackReason).toBe("MODEL_NOT_CONFIGURED");
    expect(answer.provenance.inputHash).toMatch(/^[0-9a-f]{64}$/);
    expect(answer.provenance.freshness?.status).toBe("CURRENT");
  });

  it("accepts strict model JSON that stays inside the fact authority", async () => {
    const answer = await runIntelligenceAgent({
      question: "What is the mark?",
      tool,
      input: "AAPL",
      gateway: gateway('{"fields":{"summary":"AAPL mark remains 100."}}'),
      model: "developer/example-model",
      nowSec: 1_010,
    });
    expect(answer.source).toBe("MODEL");
    expect(answer.provenance.validationOutcome).toBe("ACCEPTED");
    expect(answer.provenance.model).toBe("developer/example-model");
    expect(answer.provenance.rawOutputHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("falls back when a model invents a number", async () => {
    const answer = await runIntelligenceAgent({
      question: "What is the mark?",
      tool,
      input: "AAPL",
      gateway: gateway('{"fields":{"summary":"AAPL mark is 105."}}'),
      model: "developer/example-model",
      nowSec: 1_010,
    });
    expect(answer.source).toBe("DETERMINISTIC");
    expect(answer.provenance.fallbackReason).toBe("AUTHORITY_REJECT");
    expect(answer.fields.summary).toBe("AAPL mark is 100.");
  });

  it("falls back on non-JSON output or provider failure", async () => {
    const malformed = await runIntelligenceAgent({
      question: "What is the mark?",
      tool,
      input: "AAPL",
      gateway: gateway("AAPL mark is 100."),
      model: "developer/example-model",
      nowSec: 1_010,
    });
    expect(malformed.provenance.fallbackReason).toBe("MODEL_FORMAT_ERROR");

    const failing: ModelGateway = {
      id: "offline",
      async generate() {
        throw new Error("offline");
      },
    };
    const unavailable = await runIntelligenceAgent({
      question: "What is the mark?",
      tool,
      input: "AAPL",
      gateway: failing,
      model: "developer/example-model",
      nowSec: 1_010,
    });
    expect(unavailable.provenance.fallbackReason).toBe("PROVIDER_ERROR");
  });

  it("carries machine-readable freshness invalidation", async () => {
    const answer = await runIntelligenceAgent({
      question: "What is the mark?",
      tool: {
        ...tool,
        async read() {
          return { ...pack, live: { ...pack.live!, markPrice: 101 } };
        },
      },
      input: "AAPL",
      nowSec: 1_200,
    });
    expect(answer.provenance.freshness?.status).toBe("OUTDATED");
    expect(answer.provenance.freshness?.reasons).toEqual(
      expect.arrayContaining(["AGE_LIMIT", "PRICE_DRIFT"]),
    );
  });
});