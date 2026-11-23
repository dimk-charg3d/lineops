// Точка входа Android-приложения инженера: только экран инженера.
// Диспетчерская, движок смены и презентация в APK не попадают — их кода в приложении нет вовсе.
import React from 'react'
import ReactDOM from 'react-dom/client'
import EngineerApp from './EngineerApp'
import { ErrorBoundary } from '../components/ErrorBoundary'
import { net } from '../services/net'
import '../index.css'

// Маршруты «из коробки» (если сборка их содержит) — до первого обращения к серверу
void net.seedDefaults()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <ErrorBoundary fallbackTitle="Ошибка в приложении инженера">
      <EngineerApp />
    </ErrorBoundary>
  </React.StrictMode>,
)
