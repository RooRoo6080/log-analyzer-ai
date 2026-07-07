import React, { useState, useEffect, useRef } from 'react';
import { io } from 'socket.io-client';
import { Terminal, UploadCloud, Plus, Send, ChevronDown, ChevronRight, Activity } from 'lucide-react';

const SERVER_URL = 'http://localhost:3001';

function App() {
  const [sessions, setSessions] = useState([]);
  const [activeSessionId, setActiveSessionId] = useState(null);
  
  // Create a new tab
  const handleNewTab = () => {
    const newSession = {
      id: `temp-${Date.now()}`,
      isTemp: true,
      name: 'New Session',
      messages: [],
      socket: null
    };
    setSessions([...sessions, newSession]);
    setActiveSessionId(newSession.id);
  };

  // Upload file to convert temp session to actual session
  const handleUpload = async (file, tempSessionId) => {
    const formData = new FormData();
    formData.append('logfile', file);
    try {
      const res = await fetch(`${SERVER_URL}/api/sessions`, {
        method: 'POST',
        body: formData
      });
      const data = await res.json();
      
      const socket = io(SERVER_URL);
      socket.emit('join-session', { sessionId: data.sessionId });
      
      setSessions(prev => prev.map(s => {
        if (s.id === tempSessionId) {
          return {
            id: data.sessionId,
            isTemp: false,
            name: data.filename,
            messages: [{ type: 'system', text: `Session started with ${data.filename}` }],
            socket
          };
        }
        return s;
      }));
      setActiveSessionId(data.sessionId);
    } catch (err) {
      console.error('Upload failed:', err);
    }
  };

  const activeSession = sessions.find(s => s.id === activeSessionId);

  return (
    <>
      <div className="sidebar">
        <div className="sidebar-header">
          <span>Log Analyzer</span>
          <button className="new-tab-btn" onClick={handleNewTab}>
            <Plus size={16} />
          </button>
        </div>
        <div className="tab-list">
          {sessions.map(s => (
            <div 
              key={s.id} 
              className={`tab-item ${activeSessionId === s.id ? 'active' : ''}`}
              onClick={() => setActiveSessionId(s.id)}
            >
              <span>{s.name}</span>
            </div>
          ))}
        </div>
      </div>
      <div className="main-area">
        {!activeSession ? (
          <div className="upload-container">
            <h2 style={{color: 'var(--text-muted)'}}>Select or create a new session</h2>
          </div>
        ) : activeSession.isTemp ? (
          <div className="upload-container">
            <div className="upload-box">
              <UploadCloud size={48} color="var(--accent)" style={{marginBottom: 20}} />
              <h3>Upload Log File</h3>
              <p style={{color: 'var(--text-muted)', marginTop: 10}}>
                Upload a log file to spin up a new container and start analyzing.
              </p>
              <label className="upload-label">
                Choose File
                <input 
                  type="file" 
                  onChange={(e) => {
                    if (e.target.files[0]) handleUpload(e.target.files[0], activeSession.id);
                  }} 
                />
              </label>
            </div>
          </div>
        ) : (
          <ChatInterface session={activeSession} setSessions={setSessions} />
        )}
      </div>
    </>
  );
}

function ChatInterface({ session, setSessions }) {
  const [input, setInput] = useState('');
  const [isProcessing, setIsProcessing] = useState(false);
  const scrollRef = useRef(null);

  useEffect(() => {
    if (!session.socket) return;
    
    const handleAgentMessage = (data) => {
      setSessions(prev => prev.map(s => {
        if (s.id === session.id) {
          return { ...s, messages: [...s.messages, { type: 'agent', text: data.text }] };
        }
        return s;
      }));
    };

    const handleAgentToolStart = (data) => {
      setSessions(prev => prev.map(s => {
        if (s.id === session.id) {
          // Add a pending tool call
          return { ...s, messages: [...s.messages, { type: 'tool', cmd: data.cmd, output: null, pending: true }] };
        }
        return s;
      }));
    };

    const handleAgentTool = (data) => {
      setSessions(prev => prev.map(s => {
        if (s.id === session.id) {
          // Find the last pending tool call and update it
          const msgs = [...s.messages];
          for (let i = msgs.length - 1; i >= 0; i--) {
            if (msgs[i].type === 'tool' && msgs[i].pending) {
              msgs[i] = { ...msgs[i], output: JSON.stringify(data, null, 2), pending: false, exit: data.exit };
              break;
            }
          }
          return { ...s, messages: msgs };
        }
        return s;
      }));
    };

    const handleTurnEnd = () => {
      setIsProcessing(false);
    };

    session.socket.on('agent-message', handleAgentMessage);
    session.socket.on('agent-tool-start', handleAgentToolStart);
    session.socket.on('agent-tool', handleAgentTool);
    session.socket.on('turn-end', handleTurnEnd);

    return () => {
      session.socket.off('agent-message', handleAgentMessage);
      session.socket.off('agent-tool-start', handleAgentToolStart);
      session.socket.off('agent-tool', handleAgentTool);
      session.socket.off('turn-end', handleTurnEnd);
    };
  }, [session.socket, session.id, setSessions]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [session.messages, isProcessing]);

  const handleSend = () => {
    if (!input.trim() || isProcessing) return;
    const msg = input.trim();
    
    setSessions(prev => prev.map(s => {
      if (s.id === session.id) {
        return { ...s, messages: [...s.messages, { type: 'user', text: msg }] };
      }
      return s;
    }));
    
    setIsProcessing(true);
    session.socket.emit('send-message', { sessionId: session.id, message: msg });
    setInput('');
  };

  return (
    <div className="chat-container">
      <div className="chat-history" ref={scrollRef}>
        {session.messages.map((msg, i) => (
          <MessageBubble key={i} msg={msg} />
        ))}
        {isProcessing && (
          <div style={{display: 'flex', alignItems: 'center', gap: 10, color: 'var(--text-muted)'}}>
            <Activity size={16} className="animate-spin" />
            <span className="loading-dots">Agent is thinking</span>
          </div>
        )}
      </div>
      <div className="chat-input-container">
        <div className="chat-input-box">
          <input 
            type="text" 
            placeholder="Ask a question about the logs..."
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && handleSend()}
            disabled={isProcessing}
          />
          <button onClick={handleSend} disabled={isProcessing || !input.trim()}>
            <Send size={18} />
          </button>
        </div>
      </div>
    </div>
  );
}

function MessageBubble({ msg }) {
  const [isOpen, setIsOpen] = useState(false);

  if (msg.type === 'system') {
    return <div style={{textAlign: 'center', color: 'var(--text-muted)', fontSize: '0.85rem'}}>{msg.text}</div>;
  }
  
  if (msg.type === 'tool') {
    return (
      <details className="tool-call" open={isOpen} onClick={(e) => { e.preventDefault(); setIsOpen(!isOpen); }}>
        <summary>
          {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          <Terminal size={14} />
          <span>{msg.cmd}</span>
          {msg.pending && <span className="loading-dots" style={{marginLeft: 'auto'}}>Running</span>}
          {!msg.pending && msg.exit !== undefined && (
            <span style={{marginLeft: 'auto', color: msg.exit === 0 ? 'var(--success)' : 'var(--error)'}}>
              exit {msg.exit}
            </span>
          )}
        </summary>
        {isOpen && !msg.pending && (
          <div className="tool-call-content">
            {msg.output}
          </div>
        )}
      </details>
    );
  }

  return (
    <div className={`chat-bubble ${msg.type}`}>
      {msg.text}
    </div>
  );
}

export default App;
