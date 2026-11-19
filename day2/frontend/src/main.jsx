import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { MusicProvider } from './music_context.jsx'
import { AuthProvider } from './auth_context.jsx'
import { FeedbackProvider } from './feedback_context.jsx'
import { CountryProvider } from './country_context.jsx'
import AppErrorBoundary from './components/app_error_boundary.jsx'
import './responsive.css'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <AppErrorBoundary>
    <AuthProvider>
      <MusicProvider>
        <FeedbackProvider>
        <CountryProvider>
        <App />
        </CountryProvider>
        </FeedbackProvider>
      </MusicProvider>
    </AuthProvider>
    </AppErrorBoundary>
  </StrictMode>,
)
