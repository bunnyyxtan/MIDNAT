import {
  pgTable,
  serial,
  text,
  doublePrecision,
  timestamp,
} from "drizzle-orm/pg-core";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod/v4";

export const positionsTable = pgTable("positions", {
  id: serial("id").primaryKey(),
  address: text("address").notNull(),
  symbol: text("symbol").notNull(),
  side: text("side").notNull(), // LONG | SHORT
  sizeUsd: doublePrecision("size_usd").notNull(),
  collateralUsd: doublePrecision("collateral_usd").notNull(),
  leverage: doublePrecision("leverage").notNull(),
  entryPrice: doublePrecision("entry_price").notNull(),
  liquidationPrice: doublePrecision("liquidation_price").notNull(),
  fundingPaid: doublePrecision("funding_paid").notNull().default(0),
  /** Accrual anchor: funding has been charged up to this instant. Advanced
      by the keeper's minutely funding sweep; restart-safe (persisted). */
  fundingAccruedAt: timestamp("funding_accrued_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  status: text("status").notNull().default("OPEN"), // OPEN | CLOSED | LIQUIDATED
  realizedPnl: doublePrecision("realized_pnl"),
  exitPrice: doublePrecision("exit_price"),
  openedAt: timestamp("opened_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});

export const insertPositionSchema = createInsertSchema(positionsTable).omit({
  id: true,
  openedAt: true,
  closedAt: true,
  fundingAccruedAt: true, // server-managed accrual anchor
});
export type InsertPosition = z.infer<typeof insertPositionSchema>;
export type PositionRow = typeof positionsTable.$inferSelect;
