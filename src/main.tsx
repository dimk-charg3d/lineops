import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import EngineerApp from './engineer/EngineerApp'
import { UpdateBanner } from './components/UpdateBanner'
import './index.css'

// Приложение инженера (PWA) — тот же сайт по адресу `#/engineer`
const isEngineer = window.location.hash.startsWith('#/engineer')

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    {isEngineer ? <EngineerApp /> : <App />}
    <UpdateBanner />
  </React.StrictMode>,
)

// Оболочка приложения кэшируется для работы без сети; только в собранной версии
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js').catch(() => { /* без service worker сайт работает как обычно */ })
  })
}
