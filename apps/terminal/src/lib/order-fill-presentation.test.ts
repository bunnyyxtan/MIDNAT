import { describe, expect, it } from 'vitest';
import {
  ORDER_FILL_REASON,
  type ChainLimitOrder,
  type OrderCapacityConstraint,
  type OrderFillReason,
} from '@midnat/protocol-client';
import { orderFillPresentation } from './order-fill-presentation';

function mockOrder(
  reason: OrderFillReason | 'UNKNOWN' | null | undefined,
  capacityConstraint: OrderCapacityConstraint | null = null,
  isLong = true,
): ChainLimitOrder {
  return {
    id: 1n,
    owner: '0x0000000000000000000000000000000000000000',
    status: 1,
    isLong,
    createdAt: 0,
    expiry: 0,
    symbol: 'NVDA',
    symbolKey: '0x0000000000000000000000000000000000000000000000000000000000000000',
    collateralE6: 0n,
    sizeE6: 1_000_000_000n,
    limitPriceE8: 0n,
    reservedE6: 0n,
    fill: reason
      ? { fillable: false, execE8: null, reasonCode: 0, reason, capacityConstraint }
      : null,
  };
}

describe('orderFillPresentation', () => {
  it('explains exhausted capacity generically when constraint is missing', () => {
    expect(orderFillPresentation(mockOrder('CAPACITY_EXHAUSTED'))).toEqual({
      label: 'Queued',
      detail: 'Waiting for capacity.',
      tone: 'waiting',
    });
  });

  it.each([
    ['GLOBAL', true, 'Venue exposure limit'],
    ['MARKET', true, 'NVDA exposure limit'],
    ['SIDE', true, 'NVDA long exposure limit'],
    ['SIDE', false, 'NVDA short exposure limit'],
  ] as const)(
    'names the %s capacity gate precisely',
    (kind, isLong, label) => {
    expect(
      orderFillPresentation(
        mockOrder('CAPACITY_EXHAUSTED', {
          kind,
          limitE6: 1_500_000_000n,
          usedE6: 1_000_000_000n,
          remainingE6: 500_000_000n,
        }, isLong),
      )
    ).toEqual({
      label: 'Queued',
      detail: `${label} reached`,
      tone: 'waiting',
    });
    },
  );

  it('never exposes a contract enum as visible copy', () => {
    for (const reason of Object.values(ORDER_FILL_REASON)) {
      const presentation = orderFillPresentation(mockOrder(reason));
      expect(presentation.label, reason).not.toContain('_');
      expect(presentation.detail, reason).not.toContain('_');
    }
  });

  it('keeps unreadable and unknown states explicit', () => {
    expect(orderFillPresentation(mockOrder(null)).label).toBe('Checking status');
    expect(orderFillPresentation(mockOrder('UNKNOWN')).label).toBe('Status unavailable');
  });
});