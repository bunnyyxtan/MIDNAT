/**
 * The off-chain engine book is retired.
 *
 * WHAT IT WAS: before the clearing house was deployed, this server kept its
 * own positions and orders in Postgres and ran a keeper over them. Every
 * trade in that book was a database row: no collateral moved, no contract
 * settled it, and no wallet could prove it.
 *
 * WHY IT IS GONE: once trading moved on chain there were two books, and only
 * one of them was real. The off-chain one still accepted writes, still fed
 * open interest and volume into the market payload, and still had a keeper
 * accruing funding against it. That is how the product came to show 300 of
 * open interest against a chain book holding 2. A second book that cannot
 * settle anything is not a fallback, it is a source of false numbers, so the
 * write path was closed rather than kept "just in case".
 *
 * The rows already recorded are left in place, closed and inert. They are the
 * evidence of what the engine did before the deployment; deleting them would
 * erase the audit trail that explains the numbers in earlier reports.
 *
 * WHAT REPLACES IT: the clearing house at the address in the deployment
 * manifest. Opening, closing and liquidating happen there, positions are read
 * from it, and activity is replayed from its trade events.
 */
import type { Request, Response } from "express";

import { CONTRACTS } from "./contracts";

export const RETIRED_ENGINE_BOOK_CODE = "ENGINE_BOOK_RETIRED";

function clearingHouseAddress(): string | null {
  return CONTRACTS["clearingHouse"]?.address ?? null;
}

export function retiredEngineBookMessage(what: string): string {
  const address = clearingHouseAddress();
  const where = address
    ? `the clearing house at ${address}`
    : "the deployed clearing house";
  return (
    `${what} is retired. Midnat settles on chain: positions are opened, closed ` +
    `and liquidated by ${where}, and this server never held custody of them. ` +
    `Submit the transaction from the wallet that owns the position, and read ` +
    `positions back from the contract.`
  );
}

/** Express handler: one honest 410 for every retired engine-book route. */
export function retiredEngineBookRoute(what: string) {
  return (_req: Request, res: Response): void => {
    res.status(410).json({
      error: retiredEngineBookMessage(what),
      code: RETIRED_ENGINE_BOOK_CODE,
      clearingHouse: clearingHouseAddress(),
    });
  };
}
