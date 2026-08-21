import { type ComponentType, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ThemeProvider } from '@/lib/theme';
import { AppShell } from '@/components/app-shell';
import { ConnectSurface } from '@/components/connect-surface';
import { ErrorBoundary } from '@/components/error-boundary';
import { PrivacyCenter } from '@/components/privacy/privacy-center';
import { RiskAcknowledgement } from '@/components/legal/risk-acknowledgement';
import { Toaster } from '@/components/ui/sonner';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AcknowledgementProvider } from '@/lib/legal/use-acknowledgement';
import { ConsentProvider } from '@/lib/privacy/use-consent';
import { SessionProvider } from '@/lib/session';
import { AskMidnatProvider } from '@/lib/use-ask-midnat';
import { useResumeRefresh } from '@/lib/use-resume-refresh';
import { useWindowClass } from '@/lib/use-window-class';
import Trade from '@/pages/trade';
import Legal from '@/pages/legal';
import LegalDocumentPage from '@/pages/legal-document';
import Markets from '@/pages/markets';
import More from '@/pages/more';
import Positions from '@/pages/positions';
import Vault from '@/pages/vault';
import Portfolio from '@/pages/portfolio';
import NotFound from '@/pages/not-found';
import {
  TERMINAL_HOME,
  TERMINAL_SCREENS,
  TERMINAL_SUBROUTES,
  type TerminalScreen,
  type TerminalSubroute,
} from '@/lib/routes';
import {
  Redirect,
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
} from 'wouter';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 2_000,
      retry: 1,
    },
  },
});

/* Every screen comes from TERMINAL_SCREENS, so the router cannot serve a path
   the landing project's host redirect has not been told about. A missing entry
   here is a type error, not a silent 404 on the app subdomain. */
const SCREENS: Record<TerminalScreen, ComponentType> = {
  '/trade': Trade,
  '/markets': Markets,
  '/positions': Positions,
  '/vault': Vault,
  '/portfolio': Portfolio,
  '/more': More,
  '/legal': Legal,
};

const SUBROUTES: Record<TerminalSubroute, ComponentType> = {
  '/trade/:symbol': Trade,
  '/legal/:doc': LegalDocumentPage,
};

function Router() {
  return (
    <RoutedErrorBoundary>
      <Switch>
        <Route path="/" component={RootRedirect} />
        {TERMINAL_SCREENS.map((path) => (
          <Route key={path} path={path} component={SCREENS[path]} />
        ))}
        {TERMINAL_SUBROUTES.map((path) => (
          <Route key={path} path={path} component={SUBROUTES[path]} />
        ))}
        <Route component={NotFound} />
      </Switch>
    </RoutedErrorBoundary>
  );
}

/**
 * Front door (DESIGN-MOBILE.md V2 §12): Trade is home on every width.
 * Compact gets the mobile Trade screen, desktop gets the terminal.
 */
function RootRedirect() {
  return <Redirect to={TERMINAL_HOME} replace />;
}

/** Mounts the resume reconciliation listener inside the query provider. */
function ResumeRefresh() {
  useResumeRefresh();
  return null;
}

/**
 * Toast placement by window class: compact keeps the bottom edge clear for
 * the sticky action bar and dock, so toasts surface at the top instead.
 */
function ResponsiveToaster() {
  const wc = useWindowClass();
  return <Toaster position={wc === 'compact' ? 'top-center' : 'bottom-right'} />;
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      {/* Consent sits above the theme, because remembering a theme is one of
          the things it governs. Acknowledgement sits inside, because a trading
          gate must never be able to reach a privacy decision. */}
      <ConsentProvider>
        <ThemeProvider>
          <SessionProvider>
            <AskMidnatProvider>
              <AcknowledgementProvider>
                <TooltipProvider delayDuration={150}>
                  <ResumeRefresh />
                  <ConnectSurface />
                  <WouterRouter
                    base={import.meta.env.BASE_URL.replace(/\/$/, '')}
                  >
                    <AppShell>
                      <Router />
                    </AppShell>
                    <PrivacyCenter />
                    <RiskAcknowledgement />
                  </WouterRouter>
                  <ResponsiveToaster />
                </TooltipProvider>
              </AcknowledgementProvider>
            </AskMidnatProvider>
          </SessionProvider>
        </ThemeProvider>
      </ConsentProvider>
    </QueryClientProvider>
  );
}

export default App;
