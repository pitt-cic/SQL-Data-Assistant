import { useEffect, useState } from 'react'
import '../features/assistant/assistant.css'
import { getInfo, type Info } from '../features/assistant/api'
import Chat from '../features/assistant/Chat'
import Dashboard from '../features/assistant/Dashboard'

export default function AssistantPage() {
  const [view, setViewState] = useState<'chat' | 'dashboard'>(location.hash === '#dashboard' ? 'dashboard' : 'chat')
  const setView = (v: 'chat' | 'dashboard') => {
    history.replaceState(null, '', v === 'dashboard' ? '#dashboard' : '#')
    setViewState(v)
  }
  const [info, setInfo] = useState<Info | null>(null)
  const [infoFailed, setInfoFailed] = useState(false)

  useEffect(() => { getInfo().then(setInfo, () => setInfoFailed(true)) }, [])
  const appName = info?.app?.name ?? 'SQL Data Assistant'
  useEffect(() => { document.title = appName }, [appName])

  return (
    <div className="app">
      <header>
        <div className="brand">{appName}</div>
        <nav className="segmented">
          <button className={view === 'chat' ? 'active' : ''} onClick={() => setView('chat')}>💬 Chat</button>
          <button className={view === 'dashboard' ? 'active' : ''} onClick={() => setView('dashboard')}>📊 Dashboard</button>
        </nav>
        <div className="muted small">{info ? `${info.model} · ${info.region}` : 'Backend not reachable'}</div>
      </header>
      {/* Keep Chat mounted so the conversation survives switching to the dashboard. */}
      <main style={{ display: view === 'chat' ? 'block' : 'none' }}><Chat info={info} /></main>
      {view === 'dashboard' && <main><Dashboard info={info} infoFailed={infoFailed} /></main>}
    </div>
  )
}
