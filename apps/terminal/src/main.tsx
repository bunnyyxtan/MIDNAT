import { createRoot } from 'react-dom/client';

import App from './App';
import { ErrorBoundary } from '@/components/error-boundary';
import { installIntelligenceIdentity } from '@/lib/intelligence-identity';
import { normalizeLegacyMountPath } from '@/lib/legacy-path';
import { bootTheme } from '@/lib/theme';

import './index.css';

// Links handed out while the terminal was mounted at "/app/" are rewritten
// before the router reads the location, so an old bookmark still lands.
normalizeLegacyMountPath();

// The remembered theme is applied before the first paint, so a light-theme
// visitor does not get a dark flash. The read boots the consent gate on the
// way through and returns the default when preferences are not allowed.
bootTheme();

// Fair-use identity travels with every API call from the first render on.
installIntelligenceIdentity();

createRoot(document.getElementById('root')!, {
  // Keeps caught errors off reportError(), which would raise the dev overlay.
  onCaughtError: (error, errorInfo) => {
    console.error(error, errorInfo.componentStack);
  },
}).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
