import type { ChainLimitOrder, OrderFillReason } from '@midnat/protocol-client';

export type OrderFillTone = 'ready' | 'waiting' | 'blocked' | 'neutral';

export interface OrderFillPresentation {
  readonly label: string;
  readonly detail: string;
  readonly tone: OrderFillTone;
}

const PRESENTATION: Record<OrderFillReason | 'UNKNOWN', OrderFillPresentation> = {
  FILLABLE: {
    label: 'Ready to execute',
    detail: 'The limit is reached and the order can execute now.',
    tone: 'ready',
  },
  NOT_RESTING: {
    label: 'No longer open',
    detail: 'This order is no longer resting on chain.',
    tone: 'neutral',
  },
  EXPIRED: {
    label: 'Expired',
    detail: 'The order passed its expiry time.',
    tone: 'neutral',
  },
  NOT_LISTED: {
    label: 'Market unavailable',
    detail: 'This market is not currently listed for trading.',
    tone: 'blocked',
  },
  HALTED: {
    label: 'Market halted',
    detail: 'Trading is halted for this market.',
    tone: 'blocked',
  },
  OPENS_NOT_ALLOWED: {
    label: 'Opens paused',
    detail: 'New exposure is temporarily paused for this market.',
    tone: 'blocked',
  },
  BELOW_MIN_COLLATERAL: {
    label: 'Below minimum margin',
    detail: 'Cancel and replace this order with more margin.',
    tone: 'blocked',
  },
  BELOW_MIN_SIZE: {
    label: 'Below minimum size',
    detail: 'Cancel and replace this order with a larger size.',
    tone: 'blocked',
  },
  LEVERAGE_BELOW_FLOOR: {
    label: 'Leverage too low',
    detail: 'Cancel and replace this order with valid leverage.',
    tone: 'blocked',
  },
  LEVERAGE_ABOVE_CAP: {
    label: 'Leverage above cap',
    detail: 'Cancel and replace this order within the current leverage cap.',
    tone: 'blocked',
  },
  CAPACITY_EXHAUSTED: {
    label: 'Queued',
    detail: 'Waiting for capacity.',
    tone: 'waiting',
  },
  PRICE_UNREADABLE: {
    label: 'Waiting for a valid price',
    detail: 'The venue cannot read a valid market price right now.',
    tone: 'waiting',
  },
  LIMIT_NOT_REACHED: {
    label: 'Waiting for price',
    detail: 'The market has not reached your limit price.',
    tone: 'waiting',
  },
  OPEN_FEE_ROSE: {
    label: 'Fee reserve too low',
    detail: 'Fees rose after placement. Cancel and replace this order.',
    tone: 'blocked',
  },
  UNKNOWN: {
    label: 'Status unavailable',
    detail: 'This build does not recognize the contract’s current reason.',
    tone: 'neutral',
  },
};

export function orderFillPresentation(
  order: ChainLimitOrder,
): OrderFillPresentation {
  const reason = order.fill?.reason;
  if (!reason) {
    return {
      label: 'Checking status',
      detail: 'Reading the current fill conditions from X Layer.',
      tone: 'neutral',
    };
  }

  if (reason === 'CAPACITY_EXHAUSTED' && order.fill?.capacityConstraint) {
    const c = order.fill.capacityConstraint;
    const name =
      c.kind === 'GLOBAL'
        ? 'Venue exposure limit'
        : c.kind === 'MARKET'
          ? `${order.symbol} exposure limit`
          : `${order.symbol} ${order.isLong ? 'long' : 'short'} exposure limit`;

    return {
      label: 'Queued',
      detail: `${name} reached`,
      tone: 'waiting',
    };
  }

  return PRESENTATION[reason];
}