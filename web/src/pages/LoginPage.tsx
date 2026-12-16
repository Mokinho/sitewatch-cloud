import { useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { api, apiMode, ApiError } from '../api'
import { useAuth } from '../auth/AuthContext'
import { WakeNotice } from '../components/WakeNotice'
import { Logo } from '../components/Logo'

export function LoginPage() {
  const { user, login, loginDemo } = useAuth()
  const [params] = useSearchParams()
  const justVerified = params.get('verified') === '1'
  const [email, setEmail] = useState(params.get('email') ?? '')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [unverified, setUnverified] = useState<string | null>(null)
  const [resent, setResent] = useState(false)
  const [busy, setBusy] = useState(false)

  useEffect(() => setResent(false), [unverified])

  if (user) return <Navigate to="/" replace />

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    setUnverified(null)
    try {
      await login(email, password)
    } catch (err) {
      if (err instanceof ApiError && err.data.verification_required) setUnverified(email)
      else setError(err instanceof ApiError ? (Object.values(err.errors)[0]?.[0] ?? err.message) : 'Could not reach the server.')
    } finally {
      setBusy(false)
    }
  }

  async function resend() {
    if (!unverified) return
    await api.resendVerification(unverified).catch(() => undefined)
    setResent(true)
  }

  async function demo() {
    setBusy(true)
    await loginDemo().finally(() => setBusy(false))
  }

  return (
    <div className="login">
      <div className="login-card">
        <div className="brand brand-lg"><Logo size={44} stacked /></div>
        <h1>Know the moment a site goes down.</h1>
        <p className="muted">Uptime, response time, SSL and DNS for every website you look after — with an email the moment something breaks.</p>

        {justVerified && <p className="notice notice-good">Email confirmed. Sign in to start monitoring.</p>}

        {apiMode.demoOnly ? null : (
          <form className="form" onSubmit={submit}>
            <label className="field">
              <span>Email</span>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </label>
            <label className="field">
              <span>Password</span>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" required />
            </label>
            {error && <p className="error" role="alert">{error}</p>}
            {unverified && (
              <div className="notice" role="alert">
                Please confirm your email first — we sent a link to <b>{unverified}</b>.{' '}
                {resent ? <span>New link sent.</span> : <button type="button" className="link-btn" onClick={() => void resend()}>Send it again</button>}
              </div>
            )}
            <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
            <p className="hint">New here? <Link to="/register">Create a free account</Link></p>
          </form>
        )}

        {!apiMode.demoOnly && <div className="divider"><span>or</span></div>}
        <button className="btn btn-ghost btn-block" onClick={() => void demo()} disabled={busy}>Try the demo — no sign-up</button>
        <p className="hint">The demo runs in your browser with sample data.</p>
        <WakeNotice />
      </div>
    </div>
  )
}
