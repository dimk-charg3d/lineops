// Точка входа Android-приложения инженера: только экран инженера.
// Диспетчерская, движок смены и презентация в APK не попадают — их кода в приложении нет вовсе.
import React from 'react'
import ReactDOM from 'react-dom/client'
import EngineerApp from './EngineerApp'
import { net } from '../services/net'
import '../index.css'

// Маршруты «из коробки» (если сборка их содержит) — до первого обращения к серверу
void net.seedDefaults()

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <EngineerApp />
  </React.StrictMode>,
)
