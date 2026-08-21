import { pgTable, serial, text, bigint, doublePrecision, boolean, integer, timestamp, index } from "drizzle-orm/pg-core";

/**
 * Durable fair-use ledger for MIDNAT Intelligence.
 *
 * The bucket is the authoritative balance, so it lives in Postgres rather than
 * in process memory: an approximate edge limiter protects the service, but it
 * may not decide how much allowance a trader actually has left.
 *
 * Units are stored in thousandths so that a continuous refill (capacity / 24h)
 * accrues exactly rather than rounding to zero between two close requests.
 */
export const intelligenceBucketsTable = pgTable("intelligence_buckets", {
  /** Salted hash of the actor identity. Never the wallet address itself. */
  actorKeyHash: text("actor_key_hash").primaryKey(),
  /** CONNECTED | ANONYMOUS | SYSTEM */
  actorKind: text("actor_kind").notNull(),
  unitsMilli: bigint("units_milli", { mode: "number" }).notNull(),
  /** Refill anchor: the balance is correct as of this instant. */
  refilledAt: timestamp("refilled_at", { withTimezone: true }).notNull().defaultNow(),
  /** Policy the balance was last written under, so a retune is auditable. */
  policyVersion: text("policy_version").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export type IntelligenceBucket = typeof intelligenceBucketsTable.$inferSelect;

/**
 * One row per user-visible Intelligence operation, whatever it cost.
 *
 * Rows are written for refunded and deterministic operations too: the cost of
 * an answer the trader was not charged for is exactly what the service budget
 * and the model-avoidance metric need to see.
 */
export const intelligenceEventsTable = pgTable(
  "intelligence_events",
  {
    id: serial("id").primaryKey(),
    requestId: text("request_id").notNull(),
    actorKeyHash: text("actor_key_hash").notNull(),
    actorKind: text("actor_kind").notNull(),
    /** Salted hash of the source IP, kept only as an abuse-correlation signal. */
    ipKeyHash: text("ip_key_hash"),
    surface: text("surface").notNull(), // ASK | ORDER | DESK
    contextType: text("context_type"),
    route: text("route"), // resolved intent, once known
    model: text("model"),
    unitsReserved: integer("units_reserved").notNull(),
    unitsConsumed: integer("units_consumed").notNull(),
    modelCalls: integer("model_calls").notNull().default(0),
    inputTokens: integer("input_tokens"),
    cachedInputTokens: integer("cached_input_tokens"),
    outputTokens: integer("output_tokens"),
    /** Provider-reported cost in USD. Null when the gateway reports none. */
    reportedCostUsd: doublePrecision("reported_cost_usd"),
    costSource: text("cost_source").notNull().default("NONE"), // PROVIDER | NONE
    latencyMs: integer("latency_ms"),
    provider429: boolean("provider_429").notNull().default(false),
    provider5xx: boolean("provider_5xx").notNull().default(false),
    fallbackUsed: boolean("fallback_used").notNull().default(false),
    validatorOutcome: text("validator_outcome"),
    cacheHit: boolean("cache_hit").notNull().default(false),
    dedupeHit: boolean("dedupe_hit").notNull().default(false),
    outcome: text("outcome").notNull(), // CONSUMED | REFUNDED | FREE | DENIED
    denyReason: text("deny_reason"),
    policyVersion: text("policy_version").notNull(),
    /**
     * Written by a test run rather than by a trader. The service budget
     * recovers today's spend from this table, so a suite that records fake
     * dollars would close the real budget for the rest of the day. Every
     * reader of spend and usage excludes these rows.
     */
    synthetic: boolean("synthetic").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("intelligence_events_created_at_idx").on(t.createdAt)],
);

export type IntelligenceEvent = typeof intelligenceEventsTable.$inferSelect;
