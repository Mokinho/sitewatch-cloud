import { useState, type FormEvent } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { api, apiMode, ApiError } from '../api'
import { useAuth } from '../auth/AuthContext'
import { WakeNotice } from '../components/WakeNotice'
import { Logo } from '../components/Logo'

export function RegisterPage() {
  const { user, adopt } = useAuth()
  const [name, setName] = useState('')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [errors, setErrors] = useState<Record<string, string[]>>({})
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [resent, setResent] = useState(false)
  const [busy, setBusy] = useState(false)

  if (user) return <Navigate to="/" replace />
  if (apiMode.demoOnly) return <Navigate to="/login" replace />

  async function submit(e: FormEvent) {
    e.preventDefault()
    setBusy(true)
    setErrors({})
    try {
      apiMode.set('live')
      const res = await api.register({ name, email, password, password_confirmation: confirm })
      if ('token' in res) adopt(res)
      else setSentTo(res.email)
    } catch (err) {
      setErrors(err instanceof ApiError && Object.keys(err.errors).length ? err.errors : { form: [err instanceof Error ? err.message : 'Could not create the account.'] })
    } finally {
      setBusy(false)
    }
  }

  if (sentTo) {
    return (
      <div className="login">
        <div className="login-card">
          <div className="check-circle" aria-hidden="true">✓</div>
          <h1>Check your inbox.</h1>
          <p className="muted">We sent a confirmation link to <b>{sentTo}</b>. Click it, then sign in. The link expires in 60 minutes.</p>
          <p className="hint">
            Nothing yet? Check spam, or{' '}
            {resent ? 'a new link is on its way.' : <button type="button" className="link-btn" onClick={() => void api.resendVerification(sentTo).then(() => setResent(true))}>send it again</button>}
          </p>
          <Link to={`/login?email=${encodeURIComponent(sentTo)}`} className="btn btn-primary btn-block btn-link">Go to sign in</Link>
        </div>
      </div>
    )
  }

  return (
    <div className="login">
      <div className="login-card">
        <div className="brand brand-lg"><Logo size={44} stacked /></div>
        <h1>Create your free account.</h1>
        <p className="muted">Monitor up to 5 websites. You’ll get an email when one goes down and when it’s back.</p>
        <form className="form" onSubmit={submit} noValidate>
          <label className="field">
            <span>Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" required />
            {errors.name && <small className="error">{errors.name[0]}</small>}
          </label>
          <label className="field">
            <span>Email</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            {errors.email && <small className="error">{errors.email[0]}</small>}
          </label>
          <label className="field">
            <span>Password</span>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" minLength={8} required />
            {errors.password && <small className="error">{errors.password[0]}</small>}
          </label>
          <label className="field">
            <span>Confirm password</span>
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" required />
          </label>
          {errors.form && <p className="error" role="alert">{errors.form[0]}</p>}
          <button className="btn btn-primary btn-block" disabled={busy}>{busy ? 'Creating account…' : 'Create account'}</button>
        </form>
        <p className="hint">Already have an account? <Link to="/login">Sign in</Link></p>
        <WakeNotice />
      </div>
    </div>
  )
}
