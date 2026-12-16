import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { api, apiMode } from '../api'
import { useAuth } from '../auth/AuthContext'
import { WakeNotice } from './WakeNotice'
import { Logo } from './Logo'

export function Layout({ children }: { children: ReactNode }) {
  const { user, logout } = useAuth()

  return (
    <div className="app">
      {api.isDemo && (
        <div className="demo-bar">
          You’re in the demo with sample data — changes reset when you sign out.{' '}
          {!apiMode.demoOnly && <><button className="link-btn link-light" onClick={() => void logout()}>Create a real account</button>{' · '}</>}
          <a href="https://github.com/Mokinho/sitewatch-cloud" target="_blank" rel="noreferrer">View the code</a>
        </div>
      )}
      <header className="topbar">
        <Link to="/" className="brand" aria-label="SiteWatch home">
          <Logo size={26} />
        </Link>
        {user && (
          <div className="topbar-user">
            <span className="muted">{user.name}</span>
            <button className="btn btn-ghost" onClick={() => void logout()}>Sign out</button>
          </div>
        )}
      </header>
      <main className="container">
        <WakeNotice />
        {children}
      </main>
      <footer className="footer muted">
        Built with .NET 8, Python &amp; React by <a href="https://mokinho.github.io" target="_blank" rel="noreferrer">Faiq Zharfan</a>
      </footer>
    </div>
  )
}
