import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import EngineerApp from './engineer/EngineerApp'
import ShiftLeadApp from './shiftLead/ShiftLeadApp'
import { UpdateBanner } from './components/UpdateBanner'
import { SplashGate } from './components/Splash'
import { isNativeApp } from './services/nativeShell'
import { net } from './services/net'
import { initDevtoolsBanner } from './services/devtoolsBanner'
import './index.css'

initDevtoolsBanner();

const PitchHost = React.lazy(() => import('./pitch/PitchHost').then(m => ({ default: m.PitchHost })));

// Приложение инженера (PWA) — тот же сайт по адресу `#/engineer` или `/engineer`
const isEngineer = window.location.hash.startsWith('#/engineer') || window.location.pathname.endsWith('/engineer') || window.location.pathname.endsWith('/engineer/')
// Отдельный кабинет начальника смены — `#/shift-lead` или `/shift-lead`
const isShiftLead = window.location.hash.startsWith('#/shift-lead') || window.location.pathname.endsWith('/shift-lead') || window.location.pathname.endsWith('/shift-lead/')

// Маршруты «из коробки» (если сборка их содержит) — до первого обращения к серверу
void net.seedDefaults()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isEngineer ? <EngineerApp /> : isShiftLead ? <ShiftLeadApp /> : <SplashGate><App /></SplashGate>}
    <UpdateBanner />
    {!isEngineer && !isShiftLead && (
      <React.Suspense fallback={null}>
        <PitchHost />
      </React.Suspense>
    )}
  </React.StrictMode>,
)

// Оболочка приложения кэшируется для работы без сети; только в собранной версии.
// В Android-приложении интерфейс и так лежит в APK.
if (import.meta.env.PROD && 'serviceWorker' in navigator && !isNativeApp()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* без service worker сайт работает как обычно */ })
  })
}
