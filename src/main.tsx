import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import EngineerApp from './engineer/EngineerApp'
import ShiftLeadApp from './shiftLead/ShiftLeadApp'
import { UpdateBanner } from './components/UpdateBanner'
import { SplashGate } from './components/Splash'
import { isNativeApp } from './services/nativeShell'
import { isDesktopApp } from './services/desktop'
import { net } from './services/net'
import { initDevtoolsBanner } from './services/devtoolsBanner'
import { ErrorBoundary } from './components/ErrorBoundary'
import './index.css'

initDevtoolsBanner();

const PitchHost = React.lazy(() => import('./pitch/PitchHost').then(m => ({ default: m.PitchHost })));

// Маршруты «из коробки» (если сборка их содержит) — до первого обращения к серверу
void net.seedDefaults()

function detectApp(): 'engineer' | 'shiftLead' | 'dispatcher' {
  if (isNativeApp()) return 'engineer';
  const h = window.location.hash || '';
  const p = window.location.pathname || '';
  const isEngineer = h.startsWith('#/engineer') || h.startsWith('#engineer') || p.endsWith('/engineer') || p.endsWith('/engineer/');
  const isShiftLead = h.startsWith('#/shift-lead') || h.startsWith('#shift-lead') || p.endsWith('/shift-lead') || p.endsWith('/shift-lead/');
  return isEngineer ? 'engineer' : isShiftLead ? 'shiftLead' : 'dispatcher';
}

function RootApp() {
  const [app, setApp] = React.useState<'engineer' | 'shiftLead' | 'dispatcher'>(detectApp);

  React.useEffect(() => {
    const onNav = () => {
      setApp(detectApp());
    };
    window.addEventListener('hashchange', onNav);
    window.addEventListener('popstate', onNav);
    return () => {
      window.removeEventListener('hashchange', onNav);
      window.removeEventListener('popstate', onNav);
    };
  }, []);

  return (
    <React.StrictMode>
      <ErrorBoundary>
        {app === 'engineer' ? <EngineerApp /> : app === 'shiftLead' ? <ShiftLeadApp /> : <SplashGate><App /></SplashGate>}
        <UpdateBanner />
        {app === 'dispatcher' && (
          <React.Suspense fallback={null}>
            <PitchHost />
          </React.Suspense>
        )}
      </ErrorBoundary>
    </React.StrictMode>
  );
}

ReactDOM.createRoot(document.getElementById('root')!).render(<RootApp />);

// Оболочка приложения кэшируется для работы без сети; только в собранной версии.
// В Android-приложении интерфейс и так лежит в APK; в десктопном приложении работает встроенный шлюз.
if (import.meta.env.PROD && 'serviceWorker' in navigator && !isNativeApp() && !isDesktopApp()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* без service worker сайт работает как обычно */ })
  })
}
