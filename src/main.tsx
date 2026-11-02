import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import EngineerApp from './engineer/EngineerApp'
import ReportApp from './report/ReportApp'
import { UpdateBanner } from './components/UpdateBanner'
import { SplashGate } from './components/Splash'
import { PitchHost } from './pitch/PitchHost'
import { isNativeApp } from './services/nativeShell'
import { net } from './services/net'
import './index.css'

// Приложение инженера (PWA) — тот же сайт по адресу `#/engineer`
const isEngineer = window.location.hash.startsWith('#/engineer')
// Заявка о неисправности от пилота или другого сотрудника — `#/report?room=K7Q2`
const isReport = window.location.hash.startsWith('#/report')

// Маршруты «из коробки» (если сборка их содержит) — до первого обращения к серверу
void net.seedDefaults()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isReport ? <ReportApp /> : isEngineer ? <EngineerApp /> : <SplashGate><App /></SplashGate>}
    <UpdateBanner />
    {!isEngineer && !isReport && <PitchHost />}
  </React.StrictMode>,
)

// Оболочка приложения кэшируется для работы без сети; только в собранной версии.
// В Android-приложении интерфейс и так лежит в APK.
if (import.meta.env.PROD && 'serviceWorker' in navigator && !isNativeApp()) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* без service worker сайт работает как обычно */ })
  })
}
