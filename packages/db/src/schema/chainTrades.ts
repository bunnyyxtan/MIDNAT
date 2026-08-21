import {
  pgTable,
  serial,
  integer,
  bigint,
  text,
  timestamp,
  uniqueIndex,
  index,
} from "drizzle-orm/pg-core";

/**
 * Chain trade log: one row per trade event the clearing house emitted.
 *
 * This table is an INDEX, never a book. It holds nothing the chain does not
 * already say, it is rebuilt by replaying `PositionOpened`, `PositionClosed`
 * and `PositionLiquidated` from the deployment block, and every row carries
 * the block, log index and transaction hash that produced it, so any figure
 * derived from it can be checked against the explorer.
 *
 * It exists because activity ("what traded in the last 24 hours") has no view
 * function on the contract: the events are the only authority for it, and the
 * node refuses log queries wider than 100 blocks, so the replay has to be
 * persisted rather than repeated per request.
 */
export const chainTradesTable = pgTable(
  "chain_trades",
  {
    id: serial("id").primaryKey(),
    /**
     * WHICH clearing house emitted this event, lowercased.
     *
     * A chain can hold more than one deployment of this protocol at once, and
     * after a migration it always does: the superseded contracts stay deployed
     * and callable. Without this column the index is a bag of events from
     * whichever address the registry happened to name when each row was
     * written, and a position id means two different positions in the same
     * table. Every read filters on it, so a superseded deployment's history is
     * retained as evidence but never served as current.
     */
    clearingHouse: text("clearing_house").notNull(),
    blockNumber: bigint("block_number", { mode: "number" }).notNull(),
    logIndex: integer("log_index").notNull(),
    txHash: text("tx_hash").notNull(),
    /** OPENED | CLOSED | LIQUIDATED */
    kind: text("kind").notNull(),
    positionId: bigint("position_id", { mode: "number" }).notNull(),
    trader: text("trader").notNull(),
    symbol: text("symbol").notNull(),
    /** Notional traded, E6, as the contract recorded it for that position. */
    notionalE6: bigint("notional_e6", { mode: "number" }).notNull(),
    /**
     * Realized PnL, E6, as settled by the contract. Only close and
     * liquidation events carry one; an open has not realized anything yet,
     * so the column is null there and null never means zero.
     */
    pnlE6: bigint("pnl_e6", { mode: "number" }),
    blockTime: timestamp("block_time", { withTimezone: true }).notNull(),
  },
  (t) => [
    // The chain's own identity for a log. Replaying a block range that was
    // already indexed must be a no-op, not a double count.
    uniqueIndex("chain_trades_log_uq").on(t.blockNumber, t.logIndex),
    index("chain_trades_time_idx").on(t.blockTime),
    index("chain_trades_symbol_time_idx").on(t.symbol, t.blockTime),
    // Every serving query is scoped to one deployment, so that scope leads.
    index("chain_trades_deployment_idx").on(t.clearingHouse, t.blockTime),
    index("chain_trades_deployment_trader_idx").on(t.clearingHouse, t.trader),
  ],
);

export type ChainTradeRow = typeof chainTradesTable.$inferSelect;

/**
 * Replay cursor. One row per indexer, recording the block span that has
 * actually been read. Coverage is a claim about a time window, so the block
 * timestamps at both ends are stored with it: without them a restart cannot
 * tell whether the rows it holds span the last 24 hours or the first minute
 * after deployment.
 */
export const chainIndexCursorTable = pgTable("chain_index_cursor", {
  name: text("name").primaryKey(),
  /** First block covered, inclusive. */
  startBlock: bigint("start_block", { mode: "number" }).notNull(),
  startBlockTime: timestamp("start_block_time", {
    withTimezone: true,
  }).notNull(),
  /** Last block read, inclusive. */
  lastBlock: bigint("last_block", { mode: "number" }).notNull(),
  lastBlockTime: timestamp("last_block_time", {
    withTimezone: true,
  }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export type ChainIndexCursorRow = typeof chainIndexCursorTable.$inferSelect;
