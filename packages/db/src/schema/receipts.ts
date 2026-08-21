import {
  pgTable,
  serial,
  integer,
  text,
  timestamp,
  jsonb,
} from "drizzle-orm/pg-core";

/**
 * Reference receipts (V2 directive section 39): one canonical, reproducible
 * record per fill event (OPEN / CLOSE / LIQUIDATION) capturing the exact
 * reference, quality, divergence, policy/engine versions and execution
 * economics the fill was priced under. The receipt column stores the full
 * canonical JSON document; its shape is owned and validated by the API
 * layer (ReferenceReceipt schema in the OpenAPI spec).
 */
export const fillReceiptsTable = pgTable("fill_receipts", {
  id: serial("id").primaryKey(),
  positionId: integer("position_id").notNull(),
  kind: text("kind").notNull(), // OPEN | CLOSE | LIQUIDATION
  receipt: jsonb("receipt").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type FillReceiptRow = typeof fillReceiptsTable.$inferSelect;
