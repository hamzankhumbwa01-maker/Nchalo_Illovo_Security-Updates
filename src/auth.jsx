import { useState, useEffect } from 'react'
import { supabase } from './supabaseClient'
import { SOURCES } from './sources'

// Same accounts as the Spatial Intelligence app. Managers, pilots and admins can open the report.
export function useAuth() {
  const [session, setSession] = useState(undefined)            // undefined = still checking
  const [profile, setProfile] = useState(null)
  useEffect(() => {
    if (!supabase) { setSession(null); return }
    supabase.auth.getSession().then(({ data }) => setSession(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s))
    return () => sub.subscription.unsubscribe()
  }, [])
  const uid = session?.user?.id
  useEffect(() => {
    if (!uid) { setProfile(null); return }
    supabase.from(SOURCES.profilesTable).select('*').eq('id', uid).maybeSingle()
      .then(({ data }) => setProfile(data || { role: 'guard' }))
  }, [uid])
  const role = profile?.role || null
  const isAdmin = !!(profile?.is_admin || role === 'admin')
  return {
    checking: session === undefined || (!!uid && !profile),
    user: session?.user || null, role, isAdmin, name: profile?.full_name || session?.user?.email || '',
    disabled: profile?.active === false,
    canView: isAdmin || role === 'manager' || role === 'pilot',
    signOut: () => supabase?.auth.signOut(),
  }
}

export function LoginScreen({ message }) {
  const [email, setEmail] = useState(() => { try { return localStorage.getItem('sdr_last_email') || '' } catch { return '' } })
  const [pwd, setPwd] = useState('')
  const [err, setErr] = useState(message || '')
  const [busy, setBusy] = useState(false)
  const submit = async e => {
    e.preventDefault(); setErr(''); setBusy(true)
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password: pwd })
    setBusy(false)
    if (error) return setErr(/invalid/i.test(error.message) ? 'Wrong e-mail or password.' : error.message)
    try { localStorage.setItem('sdr_last_email', email.trim()) } catch { /* private mode */ }
  }
  return (
    <div className="login">
      <form className="login-card" onSubmit={submit}>
        <div className="login-brand">SECURITY DAILY UPDATE</div>
        <p className="login-sub">Sign in with your Spatial Intelligence account.</p>
        <label htmlFor="em">E-mail</label>
        <input id="em" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required />
        <label htmlFor="pw">Password</label>
        <input id="pw" type="password" autoComplete="current-password" value={pwd} onChange={e => setPwd(e.target.value)} required />
        {err && <div className="login-err" role="alert">{err}</div>}
        <button className="btn primary" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</button>
      </form>
    </div>
  )
}
