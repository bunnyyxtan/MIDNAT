/**
 * The chain position adapter: what the product renders from a contract row.
 *
 * The cases that matter here are the ones where the contract answers with
 * something that is NOT a number: the liquidation sentinel, whose single 0
 * carries two opposite meanings depending on side, and the null a view
 * returns when the market cannot be priced. Both have to survive the trip to
 * the UI as states, because printing 0 for either would be a lie in the
 * trader's favour on one side and against them on the other.
 */
import { describe, expect, it } from "vitest";
import { STATUS_OPEN, type ChainPosition } from "@midnat/protocol-client";
import { toPositionView } from "./positions";

function position(over: Partial<ChainPosition> = {}): ChainPosition {
  return {
    id: 4n,
    owner: "0xEa01946282AB374fca21242bBCC43f5f0C51FA6b",
    status: STATUS_OPEN,
    isLong: true,
    openedAt: 1_760_000_000,
    symbol: "NVDA",
    symbolKey: "0x00",
    sizeE6: 1_000_000n,
    collateralE6: 1_000_000n,
    entryPriceE8: 22_589_580_600n,
    unitsE6: 4_427n,
    equityE6: 1_000_400n,
    liquidationPriceE8: 282_444_645n,
    fundingOwedE6: 0n,
    maintenanceMarginE6: 10_000n,
    ...over,
  } as ChainPosition;
}

describe("toPositionView", () => {
  it("reads size, collateral, leverage and entry from the contract row", () => {
    const view = toPositionView(position(), 22_602_000_000n);
    expect(view.sizeUsd).toBe(1);
    expect(view.collateralUsd).toBe(1);
    expect(view.leverage).toBe(1);
    expect(view.entryPrice).toBeCloseTo(225.895806, 6);
    expect(view.markPrice).toBeCloseTo(226.02, 6);
    expect(view.side).toBe("LONG");
    expect(view.status).toBe("OPEN");
  });

  it("treats a real threshold as a price", () => {
    const view = toPositionView(position(), 22_602_000_000n);
    expect(view.liquidationState).toBe("PRICE");
    expect(view.liquidationPrice).toBeCloseTo(2.82444645, 8);
  });

  it("reads the 0 sentinel on a long as unreachable, never as a price of zero", () => {
    const view = toPositionView(
      position({ liquidationPriceE8: 0n }),
      22_602_000_000n,
    );
    expect(view.liquidationState).toBe("UNREACHABLE");
    expect(view.liquidationPrice).toBeNull();
  });

  it("reads the same 0 sentinel on a short as already liquidatable", () => {
    const view = toPositionView(
      position({ isLong: false, liquidationPriceE8: 0n }),
      22_602_000_000n,
    );
    expect(view.liquidationState).toBe("ALWAYS");
    expect(view.liquidationPrice).toBeNull();
  });

  it("carries a view that would not answer through as null, not zero", () => {
    const view = toPositionView(
      position({
        equityE6: null,
        fundingOwedE6: null,
        liquidationPriceE8: null,
      }),
      null,
    );
    expect(view.markPrice).toBeNull();
    expect(view.equityUsd).toBeNull();
    expect(view.unrealizedPnl).toBeNull();
    expect(view.fundingPaid).toBeNull();
    expect(view.liquidationPrice).toBeNull();
    // Size and collateral are stored state, so they stay real even when the
    // market cannot be priced.
    expect(view.sizeUsd).toBe(1);
    expect(view.collateralUsd).toBe(1);
  });

  it("splits funding out of equity so the price leg stands alone", () => {
    // equity = collateral + price pnl - funding owed
    const view = toPositionView(
      position({ equityE6: 1_050_000n, fundingOwedE6: 20_000n }),
      22_602_000_000n,
    );
    expect(view.equityUsd).toBeCloseTo(1.05, 6);
    expect(view.fundingPaid).toBeCloseTo(0.02, 6);
    expect(view.unrealizedPnl).toBeCloseTo(0.07, 6);
  });

  it("never divides by a zero collateral to invent leverage", () => {
    const view = toPositionView(
      position({ collateralE6: 0n }),
      22_602_000_000n,
    );
    expect(view.leverage).toBe(0);
    expect(Number.isFinite(view.leverage)).toBe(true);
  });
});

/**
 * SHARED-SNAPSHOT PnL. Two surfaces once showed unrealised PnL differing by
 * the last cent, and the reflex is to blame the mark: one surface priced a
 * second later than the other. These tests pin why that cannot be an
 * accounting split here, so a future edit that reintroduces one is a failing
 * test rather than a discrepancy a trader finds.
 *
 * unrealizedPnl is NOT computed from the mark. It is the contract's own equity
 * view with funding added back: equityE6 - collateralE6 + fundingOwedE6, every
 * leg an integer the clearing house settled at one block. The mark travels on
 * the view for display, but changing it moves nothing in the PnL. So two
 * surfaces reading the same view row read the same PnL to the cent, and two
 * surfaces reading two different poll snapshots differ only by the block that
 * moved between them, which is temporal, not an accounting fault.
 */
describe("unrealised PnL is the contract's equity, not a mark computation", () => {
  it("ignores the mark entirely: the same row yields the same PnL at any mark", () => {
    const row = position({ equityE6: 1_050_000n, fundingOwedE6: 20_000n });
    const atOneMark = toPositionView(row, 22_602_000_000n);
    const atAnother = toPositionView(row, 30_000_000_000n);
    // The mark moved a third; the PnL did not move at all.
    expect(atAnother.markPrice).not.toBe(atOneMark.markPrice);
    expect(atAnother.unrealizedPnl).toBe(atOneMark.unrealizedPnl);
    expect(atOneMark.unrealizedPnl).toBeCloseTo(0.07, 6);
  });

  it("would still price PnL when the market cannot be marked at all", () => {
    // A null mark nulls markPrice, but equity is a stored contract view, so
    // PnL stands. A surface that recomputed PnL from the mark would have to
    // print null here; this one does not.
    const view = toPositionView(
      position({ equityE6: 1_050_000n, fundingOwedE6: 20_000n }),
      null,
    );
    expect(view.markPrice).toBeNull();
    expect(view.unrealizedPnl).toBeCloseTo(0.07, 6);
  });

  it("carries the mark's own timestamp so a surface can state which mark it used", () => {
    // The provenance travels with the price out of one market read, so a
    // surface can never show one report's price with another report's age.
    const view = toPositionView(position(), 22_602_000_000n, {
      anchoredAt: 1_760_000_123,
      maxAgeSec: 90,
    });
    expect(view.markAnchoredAt).toBe(1_760_000_123);
    expect(view.markMaxAgeSec).toBe(90);
  });
});
