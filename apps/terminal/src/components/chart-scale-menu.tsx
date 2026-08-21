import { Settings2 } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import type { ScaleMode } from '@/lib/chart-store';

interface ChartScaleMenuProps {
  scaleMode: ScaleMode;
  onScaleMode: (mode: ScaleMode) => void;
  autoScale: boolean;
  onAutoScale: (on: boolean) => void;
  countdown: boolean;
  onCountdown: (on: boolean) => void;
}

/**
 * Price scale controls (terminal upgrade): auto scale, regular / percent /
 * log modes, and the bar close countdown. All native lightweight-charts
 * capabilities, so every option here does exactly what it says.
 */
export function ChartScaleMenu({
  scaleMode,
  onScaleMode,
  autoScale,
  onAutoScale,
  countdown,
  onCountdown,
}: ChartScaleMenuProps) {
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-testid="button-chart-settings"
              aria-label="Chart settings"
              className="hover-elevate flex h-6 w-6 items-center justify-center rounded text-muted-foreground"
            >
              <Settings2 className="size-3.5" aria-hidden />
            </button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">
          <p className="text-xs">Price scale and chart settings</p>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel className="text-xs">Price scale</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          data-testid="menuitem-auto-scale"
          checked={autoScale}
          onCheckedChange={(v) => onAutoScale(v === true)}
        >
          Auto scale
        </DropdownMenuCheckboxItem>
        <DropdownMenuRadioGroup
          value={scaleMode}
          onValueChange={(v) => onScaleMode(v as ScaleMode)}
        >
          <DropdownMenuRadioItem data-testid="menuitem-scale-regular" value="regular">
            Regular
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem data-testid="menuitem-scale-percent" value="percent">
            Percent
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem data-testid="menuitem-scale-log" value="log">
            Logarithmic
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuLabel className="text-xs">Chart</DropdownMenuLabel>
        <DropdownMenuCheckboxItem
          data-testid="menuitem-countdown"
          checked={countdown}
          onCheckedChange={(v) => onCountdown(v === true)}
        >
          Bar close countdown
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
