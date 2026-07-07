const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const { spawn } = require('child_process');
const cors = require('cors');

const app = express();
app.use(cors());
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const SESSIONS_DIR = path.join(__dirname, '..', '.sessions');
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

// Multer storage
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const sessionId = uuidv4();
    const sessionPath = path.join(SESSIONS_DIR, sessionId);
    fs.mkdirSync(sessionPath, { recursive: true });
    req.sessionId = sessionId;
    cb(null, sessionPath);
  },
  filename: (req, file, cb) => {
    cb(null, file.originalname);
  }
});
const upload = multer({ storage });

// API endpoint to create a session
app.post('/api/sessions', upload.single('logfile'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({
    sessionId: req.sessionId,
    filename: req.file.originalname,
  });
});

// Manage active Docker processes
const activeProcesses = {};

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('join-session', ({ sessionId }) => {
    socket.join(sessionId);
    console.log(`Socket ${socket.id} joined session ${sessionId}`);

    if (!activeProcesses[sessionId]) {
      const sessionPath = path.join(SESSIONS_DIR, sessionId);
      
      // Spawn docker container
      // Note: we use -i to keep stdin open. -t is not strictly needed and can cause weird character encoding.
      const dockerArgs = [
        'run', '-i', '--rm',
        '-v', `${sessionPath}:/logs:ro`,
        // Include the secrets volume for openrouter key
        '-v', `${path.join(__dirname, '..', 'openrouter_key.txt')}:/run/secrets/openrouter_key:ro`,
        '--cap-drop=ALL',
        '--security-opt=no-new-privileges:true',
        'log-analyzer-ai-agent'
      ];

      console.log(`Starting agent for session ${sessionId}...`);
      const child = spawn('docker', dockerArgs);
      activeProcesses[sessionId] = child;

      child.stdout.on('data', (data) => {
        const text = data.toString();
        // Check for __TURN_END__
        if (text.includes('__TURN_END__')) {
            const cleaned = text.replace('__TURN_END__', '');
            if (cleaned.trim()) {
                io.to(sessionId).emit('agent-message', { text: cleaned });
            }
            io.to(sessionId).emit('turn-end');
        } else {
            // Also ignore the prompt "? "
            if (text.trim() === '?' || text.trim() === 'Log Analyzer Agent (type \'quit\' to exit)\n?') {
                // Initial prompt, we can ignore
            } else {
                io.to(sessionId).emit('agent-message', { text });
            }
        }
      });

      child.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        for (const line of lines) {
            if (!line.trim()) continue;
            try {
                // Try parsing as JSON (tool calls)
                const parsed = JSON.parse(line);
                io.to(sessionId).emit('agent-tool', parsed);
            } catch (e) {
                // If not JSON, it might be the "  ▸ run_shell:" string or other stderr
                if (line.includes('▸ run_shell:')) {
                   io.to(sessionId).emit('agent-tool-start', { cmd: line.replace('  ▸ run_shell:', '').trim() });
                } else {
                   console.error(`[Session ${sessionId} stderr]:`, line);
                }
            }
        }
      });

      child.on('close', (code) => {
        console.log(`Session ${sessionId} exited with code ${code}`);
        io.to(sessionId).emit('session-closed');
        delete activeProcesses[sessionId];
      });
    }
  });

  socket.on('send-message', ({ sessionId, message }) => {
    const child = activeProcesses[sessionId];
    if (child && child.stdin.writable) {
      child.stdin.write(message + '\n');
    } else {
      socket.emit('error', 'Session process not running');
    }
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
  });
});

const PORT = 3001;
server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
