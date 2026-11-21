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
import './index.css'

initDevtoolsBanner();

const PitchHost = React.lazy(() => import('./pitch/PitchHost').then(m => ({ default: m.PitchHost })));

// Маршруты «из коробки» (если сборка их содержит) — до первого обращения к серверу
void net.seedDefaults()

function RootApp() {
  const [app, setApp] = React.useState<'engineer' | 'shiftLead' | 'dispatcher'>(() => {
    const isEngineer = window.location.hash.startsWith('#/engineer') || window.location.pathname.endsWith('/engineer') || window.location.pathname.endsWith('/engineer/');
    const isShiftLead = window.location.hash.startsWith('#/shift-lead') || window.location.pathname.endsWith('/shift-lead') || window.location.pathname.endsWith('/shift-lead/');
    return isEngineer ? 'engineer' : isShiftLead ? 'shiftLead' : 'dispatcher';
  });

  React.useEffect(() => {
    const onNav = () => {
      const isEngineer = window.location.hash.startsWith('#/engineer') || window.location.pathname.endsWith('/engineer') || window.location.pathname.endsWith('/engineer/');
      const isShiftLead = window.location.hash.startsWith('#/shift-lead') || window.location.pathname.endsWith('/shift-lead') || window.location.pathname.endsWith('/shift-lead/');
      setApp(isEngineer ? 'engineer' : isShiftLead ? 'shiftLead' : 'dispatcher');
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
      {app === 'engineer' ? <EngineerApp /> : app === 'shiftLead' ? <ShiftLeadApp /> : <SplashGate><App /></SplashGate>}
      <UpdateBanner />
      {app === 'dispatcher' && (
        <React.Suspense fallback={null}>
          <PitchHost />
        </React.Suspense>
      )}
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
