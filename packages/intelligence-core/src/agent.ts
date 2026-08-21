import {
  extractJsonObject,
  runIntelligencePipeline,
  sha256Hex,
  stableStringify,
  type AuthorityContext,
  type PipelineOutcome,
  type ProseField,
} from "./aiGuardrails";
import {
  evaluateFreshness,
  type AnalysisSnapshot,
  type FreshnessResult,
  type LiveFreshnessContext,
} from "./freshness";
import { GUIDANCE_POLICY_VERSION } from "./intelligence/guidancePolicy";

export const INTELLIGENCE_CORE_VERSION = "midnat-public-agent/1.0.0";

export interface FieldContract
  extends Omit<ProseField, "text"> {}

export interface DeterministicFactPack {
  facts: Readonly<Record<string, unknown>>;
  authority: AuthorityContext;
  fields: readonly FieldContract[];
  fallback: Readonly<Record<string, string | undefined>>;
  snapshot?: AnalysisSnapshot;
  live?: LiveFreshnessContext;
}

export interface FactTool<Input> {
  readonly name: string;
  readonly version: string;
  read(input: Input): Promise<DeterministicFactPack>;
}

export interface ModelRequest {
  model: string;
  prompt: string;
}

export interface ModelResponse {
  model: string;
  text: string;
}

export interface ModelGateway {
  readonly id: string;
  generate(request: ModelRequest): Promise<ModelResponse>;
}

export interface AgentRequest<Input> {
  question: string;
  tool: FactTool<Input>;
  input: Input;
  gateway?: ModelGateway;
  /** Required when a gateway is present. No model is silently selected. */
  model?: string;
  nowSec: number;
}

export type FallbackReason =
  | "MODEL_NOT_CONFIGURED"
  | "PROVIDER_ERROR"
  | "MODEL_FORMAT_ERROR"
  | Exclude<PipelineOutcome, "ACCEPTED">;

export interface IntelligenceProvenance {
  agentVersion: string;
  guidancePolicyVersion: string;
  tool: { name: string; version: string };
  gateway: string | null;
  model: string | null;
  source: "MODEL" | "DETERMINISTIC";
  fallbackReason: FallbackReason | null;
  validationOutcome: PipelineOutcome;
  inputHash: string;
  rawOutputHash: string | null;
  outputHash: string;
  freshness: FreshnessResult | null;
}

export interface IntelligenceAnswer {
  source: "MODEL" | "DETERMINISTIC";
  fields: Readonly<Record<string, string | undefined>>;
  provenance: IntelligenceProvenance;
}

function modelPrompt(
  question: string,
  pack: DeterministicFactPack,
): string {
  return [
    "You write concise MIDNAT explanatory prose from deterministic facts.",
    "Never add a number or market symbol that is absent from the fact pack.",
    "Never predict price direction or tell the trader what action to take.",
    'Return exactly one JSON object shaped as {"fields":{"fieldName":"text"}}.',
    `Question: ${question}`,
    `Field contracts: ${stableStringify(pack.fields)}`,
    `Fact pack: ${stableStringify(pack.facts)}`,
  ].join("\n");
}

function parseFields(
  raw: string,
  contracts: readonly FieldContract[],
): Record<string, string | undefined> {
  const parsed = JSON.parse(extractJsonObject(raw)) as unknown;
  if (
    typeof parsed !== "object" ||
    parsed === null ||
    Array.isArray(parsed) ||
    Object.keys(parsed).length !== 1 ||
    !("fields" in parsed)
  ) {
    throw new Error("model output must contain only fields");
  }
  const fields = (parsed as { fields: unknown }).fields;
  if (
    typeof fields !== "object" ||
    fields === null ||
    Array.isArray(fields)
  ) {
    throw new Error("model fields must be an object");
  }
  const allowed = new Set(contracts.map((field) => field.name));
  for (const [name, value] of Object.entries(fields)) {
    if (!allowed.has(name) || typeof value !== "string") {
      throw new Error(`invalid model field: ${name}`);
    }
  }
  return Object.fromEntries(
    contracts.map((field) => [
      field.name,
      (fields as Record<string, string | undefined>)[field.name],
    ]),
  );
}

function validateFields(
  pack: DeterministicFactPack,
  values: Readonly<Record<string, string | undefined>>,
) {
  return runIntelligencePipeline(
    pack.fields.map((field) => ({ ...field, text: values[field.name] })),
    pack.authority,
  );
}

function freshnessFor(
  pack: DeterministicFactPack,
  nowSec: number,
): FreshnessResult | null {
  return pack.snapshot && pack.live
    ? evaluateFreshness(pack.snapshot, pack.live, nowSec)
    : null;
}

export async function runIntelligenceAgent<Input>(
  request: AgentRequest<Input>,
): Promise<IntelligenceAnswer> {
  const pack = await request.tool.read(request.input);
  const inputHash = sha256Hex(
    stableStringify({
      question: request.question,
      tool: { name: request.tool.name, version: request.tool.version },
      facts: pack.facts,
      authority: pack.authority,
      fields: pack.fields,
    }),
  );
  const deterministic = validateFields(pack, pack.fallback);
  if (deterministic.outcome !== "ACCEPTED") {
    throw new Error(
      `deterministic fallback failed validation: ${deterministic.outcome}:${deterministic.code ?? "UNKNOWN"}`,
    );
  }

  const finish = (
    source: "MODEL" | "DETERMINISTIC",
    fields: Readonly<Record<string, string | undefined>>,
    validationOutcome: PipelineOutcome,
    fallbackReason: FallbackReason | null,
    gateway: string | null,
    model: string | null,
    rawOutputHash: string | null,
  ): IntelligenceAnswer => ({
    source,
    fields,
    provenance: {
      agentVersion: INTELLIGENCE_CORE_VERSION,
      guidancePolicyVersion: GUIDANCE_POLICY_VERSION,
      tool: { name: request.tool.name, version: request.tool.version },
      gateway,
      model,
      source,
      fallbackReason,
      validationOutcome,
      inputHash,
      rawOutputHash,
      outputHash: sha256Hex(stableStringify(fields)),
      freshness: freshnessFor(pack, request.nowSec),
    },
  });

  if (!request.gateway || !request.model) {
    return finish(
      "DETERMINISTIC",
      deterministic.fields,
      deterministic.outcome,
      "MODEL_NOT_CONFIGURED",
      request.gateway?.id ?? null,
      request.model ?? null,
      null,
    );
  }

  let response: ModelResponse;
  try {
    response = await request.gateway.generate({
      model: request.model,
      prompt: modelPrompt(request.question, pack),
    });
  } catch {
    return finish(
      "DETERMINISTIC",
      deterministic.fields,
      deterministic.outcome,
      "PROVIDER_ERROR",
      request.gateway.id,
      request.model,
      null,
    );
  }

  const rawOutputHash = sha256Hex(response.text);
  let modelFields: Record<string, string | undefined>;
  try {
    modelFields = parseFields(response.text, pack.fields);
  } catch {
    return finish(
      "DETERMINISTIC",
      deterministic.fields,
      deterministic.outcome,
      "MODEL_FORMAT_ERROR",
      request.gateway.id,
      response.model,
      rawOutputHash,
    );
  }

  const validated = validateFields(pack, modelFields);
  if (validated.outcome !== "ACCEPTED") {
    return finish(
      "DETERMINISTIC",
      deterministic.fields,
      validated.outcome,
      validated.outcome,
      request.gateway.id,
      response.model,
      rawOutputHash,
    );
  }
  return finish(
    "MODEL",
    validated.fields,
    validated.outcome,
    null,
    request.gateway.id,
    response.model,
    rawOutputHash,
  );
}