import React, { useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import { UploadCloud, Plus, Send, ChevronRight, FileText, X } from 'lucide-react';
import { marked } from 'marked';

// Configure marked options
marked.setOptions({
  breaks: true,
  gfm: true
});

const SERVER_URL = 'http://localhost:3001';

function App() {
  const [sessions, setSessions] = useState([]);
  const [activeId, setActiveId] = useState(null);

  const handleNewTab = () => {
    const s = { id: `temp-${Date.now()}`, isTemp: true, name: 'New Session', log: [], socket: null };
    setSessions(prev => [...prev, s]);
    setActiveId(s.id);
  };

  const handleCloseTab = (id) => {
    const s = sessions.find(sess => sess.id === id);
    if (s && s.socket) {
      s.socket.disconnect(); // Triggers server-side docker container cleanup
    }

    const nextSessions = sessions.filter(sess => sess.id !== id);
    setSessions(nextSessions);

    if (activeId === id) {
      if (nextSessions.length > 0) {
        setActiveId(nextSessions[nextSessions.length - 1].id);
      } else {
        setActiveId(null);
      }
    }
  };

  const handleUpload = async (file, tempId) => {
    const form = new FormData();
    form.append('logfile', file);
    try {
      const res = await fetch(`${SERVER_URL}/api/sessions`, { method: 'POST', body: form });
      const data = await res.json();
      const sock = io(SERVER_URL);
      sock.emit('join-session', { sessionId: data.sessionId });

      setSessions(prev => prev.map(s =>
        s.id === tempId
          ? { id: data.sessionId, isTemp: false, name: data.filename,
              log: [{ kind: 'system', text: `Analyzing ${data.filename}` }], socket: sock }
          : s
      ));
      setActiveId(data.sessionId);
    } catch (e) { console.error('Upload failed', e); }
  };

  const active = sessions.find(s => s.id === activeId);

  return (
    <>
      <div className="sidebar">
        <div className="sidebar-header">
          <span>Sessions</span>
          <button className="new-tab-btn" onClick={handleNewTab}><Plus size={14} /></button>
        </div>
        <div className="tab-list">
          {sessions.map(s => (
            <div key={s.id} className={`tab-item ${activeId === s.id ? 'active' : ''}`}
                 onClick={() => setActiveId(s.id)}>
              <FileText size={14} className="tab-icon" style={{flexShrink: 0}} />
              <span style={{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',flex:1}}>{s.name}</span>
              <button className="close-tab-btn" onClick={(e) => {
                e.stopPropagation();
                handleCloseTab(s.id);
              }}>
                <X size={12} />
              </button>
            </div>
          ))}
        </div>
      </div>
      <div className="main-area">
        {!active ? (
          <div className="upload-container">
            <p style={{color:'var(--text-muted)'}}>Create a session to get started</p>
          </div>
        ) : active.isTemp ? (
          <div className="upload-container">
            <div className="upload-box">
              <UploadCloud size={36} color="var(--accent)" style={{marginBottom:16}} />
              <h3>Upload a log file</h3>
              <p style={{color:'var(--text-muted)',marginTop:4,fontSize:12}}>
                A new sandboxed container will be created for this file.
              </p>
              <label className="upload-label">
                Choose file
                <input type="file" onChange={e => { if (e.target.files[0]) handleUpload(e.target.files[0], active.id); }} />
              </label>
            </div>
          </div>
        ) : (
          <Chat session={active} setSessions={setSessions} />
        )}
      </div>
    </>
  );
}


function Chat({ session, setSessions }) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef(null);

  // Append a non-agent entry to this session's log
  const append = useCallback((entry) => {
    setSessions(prev => prev.map(s =>
      s.id === session.id ? { ...s, log: [...s.log, entry] } : s
    ));
  }, [session.id, setSessions]);

  // Append or accumulate agent stdout
  const appendAgentText = useCallback((text) => {
    setSessions(prev => prev.map(s => {
      if (s.id !== session.id) return s;
      const log = [...s.log];
      if (log.length > 0 && log[log.length - 1].kind === 'agent') {
        const last = log[log.length - 1];
        log[log.length - 1] = { ...last, text: last.text + '\n' + text };
      } else {
        log.push({ kind: 'agent', text });
      }
      return { ...s, log };
    }));
  }, [session.id, setSessions]);

  // Update the last tool entry (match by cmd)
  const completeTool = useCallback((cmd, exit, output) => {
    setSessions(prev => prev.map(s => {
      if (s.id !== session.id) return s;
      const log = [...s.log];
      for (let i = log.length - 1; i >= 0; i--) {
        if (log[i].kind === 'tool' && log[i].cmd === cmd && log[i].pending) {
          log[i] = { ...log[i], pending: false, exit, output };
          break;
        }
      }
      return { ...s, log };
    }));
  }, [session.id, setSessions]);

  useEffect(() => {
    const sock = session.socket;
    if (!sock) return;

    const onStdout  = (d) => appendAgentText(d.text);
    const onToolS   = (d) => append({ kind: 'tool', cmd: d.cmd, pending: true, exit: null });
    const onToolR   = (d) => completeTool(d.cmd, d.exit, d.output || '');
    const onTurnEnd = () => {
      setBusy(false);
      // Safety net: force-complete any tools still stuck on pending
      setSessions(prev => prev.map(s => {
        if (s.id !== session.id) return s;
        const hasPending = s.log.some(e => e.kind === 'tool' && e.pending);
        if (!hasPending) return s;
        return { ...s, log: s.log.map(e =>
          e.kind === 'tool' && e.pending ? { ...e, pending: false, exit: null, output: '' } : e
        )};
      }));
    };
    const onClosed  = ()  => { setBusy(false); append({ kind: 'system', text: 'Session ended.' }); };
    const onError   = (d) => { setBusy(false); append({ kind: 'system', text: `Error: ${d.message}` }); };

    sock.on('agent-stdout', onStdout);
    sock.on('tool-start',   onToolS);
    sock.on('tool-result',  onToolR);
    sock.on('turn-end',     onTurnEnd);
    sock.on('session-closed', onClosed);
    sock.on('session-error',  onError);

    return () => {
      sock.off('agent-stdout', onStdout);
      sock.off('tool-start',   onToolS);
      sock.off('tool-result',  onToolR);
      sock.off('turn-end',     onTurnEnd);
      sock.off('session-closed', onClosed);
      sock.off('session-error',  onError);
    };
  }, [session.socket, append, appendAgentText, completeTool]);

  // Auto-scroll
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [session.log, busy]);

  const send = () => {
    if (!input.trim() || busy) return;
    append({ kind: 'user', text: input.trim() });
    setBusy(true);
    session.socket.emit('send-message', { sessionId: session.id, message: input.trim() });
    setInput('');
  };

  return (
    <div className="chat-container">
      <div className="chat-history">
        {session.log.map((entry, i) => <LogEntry key={i} entry={entry} />)}
        {busy && (
          <div className="thinking">
            <div className="thinking-dots"><span/><span/><span/></div>
            <span>Agent is thinking</span>
          </div>
        )}
        <div ref={endRef} />
      </div>
      <div className="chat-input-area">
        <div className="chat-input-box">
          <input
            placeholder="Ask about the logs…"
            value={input}
            onChange={e => setInput(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && send()}
            disabled={busy}
          />
          <button onClick={send} disabled={busy || !input.trim()}>
            <Send size={16} />
          </button>
        </div>
      </div>
    </div>
  );
}


function LogEntry({ entry }) {
  const [open, setOpen] = useState(false);

  if (entry.kind === 'system') return <div className="msg-system">{entry.text}</div>;
  if (entry.kind === 'user')   return <div className="message-group"><div className="msg-user">{entry.text}</div></div>;
  
  if (entry.kind === 'agent') {
    const rawHtml = marked.parse(entry.text || '');
    return (
      <div 
        className="msg-agent markdown-content" 
        dangerouslySetInnerHTML={{ __html: rawHtml }} 
      />
    );
  }

  if (entry.kind === 'tool') {
    const statusClass = entry.pending ? 'running' : (entry.exit === 0 ? 'ok' : 'fail');
    const statusText  = entry.pending ? '⟳ running' : (entry.exit === 0 ? '✓' : `✗ exit ${entry.exit}`);

    return (
      <div className="tool-row">
        <div className="tool-header" onClick={() => !entry.pending && setOpen(o => !o)}>
          <ChevronRight size={12} className={`tool-chevron ${open ? 'open' : ''}`} />
          <span className="tool-cmd">{entry.cmd}</span>
          <span className={`tool-status ${statusClass}`}>{statusText}</span>
        </div>
        {open && !entry.pending && (
          <div className="tool-output">
            {entry.output || '(no output captured)'}
          </div>
        )}
      </div>
    );
  }

  return null;
}

export default App;
