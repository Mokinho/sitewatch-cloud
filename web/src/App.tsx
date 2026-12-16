import { lazy, Suspense, type ReactNode } from 'react'
import { HashRouter, Navigate, Route, Routes } from 'react-router-dom'
import { AuthProvider, useAuth } from './auth/AuthContext'
import { Layout } from './components/Layout'
import { DashboardPage } from './pages/DashboardPage'
import { LoginPage } from './pages/LoginPage'
import { RegisterPage } from './pages/RegisterPage'

// The site page pulls in the chart library, so load it only when needed.
const SitePage = lazy(() => import('./pages/SitePage').then((m) => ({ default: m.SitePage })))

function RequireAuth({ children }: { children: ReactNode }) {
  const { user, ready } = useAuth()
  if (!ready) return <div className="skeleton" />
  return user ? <Layout>{children}</Layout> : <Navigate to="/login" replace />
}

export default function App() {
  return (
    // HashRouter keeps deep links working on static hosts like GitHub Pages.
    <HashRouter>
      <AuthProvider>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="/register" element={<RegisterPage />} />
          <Route path="/" element={<RequireAuth><DashboardPage /></RequireAuth>} />
          <Route path="/sites/:id" element={<RequireAuth><Suspense fallback={<div className="skeleton" />}><SitePage /></Suspense></RequireAuth>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </AuthProvider>
    </HashRouter>
  )
}
