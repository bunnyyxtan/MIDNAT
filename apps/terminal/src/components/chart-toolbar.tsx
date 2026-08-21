import { Eye, EyeOff, MousePointer2, Minus, Ruler, Trash2 } from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ChartTool } from '@/lib/chart-store';
import { cn } from '@/lib/utils';

const BTN_CLS =
  'hover-elevate flex h-6 items-center justify-center rounded px-1.5 text-muted-foreground transition-colors';
const ACTIVE_CLS = 'bg-secondary text-foreground';

function ToolButton({
  label,
  hint,
  active,
  disabled,
  onClick,
  testId,
  children,
}: {
  label: string;
  hint?: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
  testId: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-testid={testId}
          aria-label={label}
          aria-pressed={active === true}
          disabled={disabled}
          onClick={onClick}
          className={cn(BTN_CLS, active && ACTIVE_CLS, disabled && 'opacity-40')}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom" className="max-w-[220px]">
        <p className="text-xs leading-snug">
          <span className="font-medium">{label}</span>
          {hint ? <span className="tooltip-muted"> {'\u00b7'} {hint}</span> : null}
        </p>
      </TooltipContent>
    </Tooltip>
  );
}

interface ChartToolbarProps {
  activeTool: ChartTool | null;
  onToolChange: (tool: ChartTool | null) => void;
  drawingsHidden: boolean;
  onToggleHidden: () => void;
  hasDrawings: boolean;
  onClear: () => void;
}

/**
 * Chart annotation tools (terminal upgrade). Deliberately small: horizontal
 * levels, fib retracement, measure, and one risk/reward plan per market.
 * These are the tools the engine can honestly serve; freehand drawing and
 * indicator zoos are out of scope by decision, not omission.
 */
export function ChartToolbar({
  activeTool,
  onToolChange,
  drawingsHidden,
  onToggleHidden,
  hasDrawings,
  onClear,
}: ChartToolbarProps) {
  const pick = (tool: ChartTool) => onToolChange(activeTool === tool ? null : tool);

  return (
    <div className="flex items-center gap-0.5">
      <ToolButton
        label="Cursor"
        active={activeTool === null}
        onClick={() => onToolChange(null)}
        testId="button-tool-cursor"
      >
        <MousePointer2 className="size-3.5" aria-hidden />
      </ToolButton>
      <ToolButton
        label="Horizontal level"
        hint="click a price on the chart"
        active={activeTool === 'level'}
        onClick={() => pick('level')}
        testId="button-tool-level"
      >
        <Minus className="size-3.5" aria-hidden />
      </ToolButton>
      <ToolButton
        label="Fib retracement"
        hint="click one swing, then the other"
        active={activeTool === 'fib'}
        onClick={() => pick('fib')}
        testId="button-tool-fib"
      >
        <span className="font-mono text-[10px] font-semibold tracking-wide">FIB</span>
      </ToolButton>
      <ToolButton
        label="Measure"
        hint="click start, then end"
        active={activeTool === 'measure'}
        onClick={() => pick('measure')}
        testId="button-tool-measure"
      >
        <Ruler className="size-3.5" aria-hidden />
      </ToolButton>
      <ToolButton
        label="Risk / reward"
        hint="click entry, target, then stop"
        active={activeTool === 'rr'}
        onClick={() => pick('rr')}
        testId="button-tool-rr"
      >
        <span className="font-mono text-[10px] font-semibold tracking-wide">R/R</span>
      </ToolButton>

      <div className="mx-1 h-4 w-px bg-border/70" aria-hidden />

      <ToolButton
        label={drawingsHidden ? 'Show drawings' : 'Hide drawings'}
        active={drawingsHidden}
        onClick={onToggleHidden}
        testId="button-toggle-drawings"
      >
        {drawingsHidden ? (
          <EyeOff className="size-3.5" aria-hidden />
        ) : (
          <Eye className="size-3.5" aria-hidden />
        )}
      </ToolButton>
      <ToolButton
        label="Clear drawings"
        hint="removes levels, fibs and the R/R plan on this market"
        disabled={!hasDrawings}
        onClick={onClear}
        testId="button-clear-drawings"
      >
        <Trash2 className="size-3.5" aria-hidden />
      </ToolButton>
    </div>
  );
}
