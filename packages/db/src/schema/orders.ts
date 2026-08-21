import {
  pgTable,
  serial,
  text,
  doublePrecision,
  integer,
  timestamp,
} from "drizzle-orm/pg-core";

/**
 * Resting limit orders. Market orders never rest; they execute immediately
 * via POST /positions. A limit order converts into a position when the mark
 * crosses its price AND the breathing leverage cap allows its leverage.
 */
export const ordersTable = pgTable("orders", {
  id: serial("id").primaryKey(),
  address: text("address").notNull(),
  symbol: text("symbol").notNull(),
  side: text("side").notNull(), // LONG | SHORT
  type: text("type").notNull().default("LIMIT"), // LIMIT
  limitPrice: doublePrecision("limit_price").notNull(),
  collateralUsd: doublePrecision("collateral_usd").notNull(),
  leverage: doublePrecision("leverage").notNull(),
  status: text("status").notNull().default("OPEN"), // OPEN | FILLED | CANCELLED
  positionId: integer("position_id"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  filledAt: timestamp("filled_at", { withTimezone: true }),
  cancelledAt: timestamp("cancelled_at", { withTimezone: true }),
});

export type OrderRow = typeof ordersTable.$inferSelect;
