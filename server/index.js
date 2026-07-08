const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const multer = require('multer');
const { v4: uuidv4 } = require('uuid');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const cors = require('cors');

const app = express();
app.use(cors());
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' }
});

const SESSIONS_DIR = path.join(__dirname, '..', 'sessions');
if (!fs.existsSync(SESSIONS_DIR)) fs.mkdirSync(SESSIONS_DIR, { recursive: true });

function toHostPath(containerPath) {
  const hostProto = process.env.HOST_PROJECT_PATH;
  if (!hostProto) {
    return containerPath;
  }
  // Translate from container absolute path (/app/...) to host absolute path
  const relative = path.relative('/app', containerPath);
  return path.join(hostProto, relative);
}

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

app.post('/api/sessions', upload.single('logfile'), (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  res.json({
    sessionId: req.sessionId,
    filename: req.file.originalname,
  });
});

// Serve frontend in production
app.use(express.static(path.join(__dirname, '../client/dist')));
app.get('*splat', (req, res) => {
  res.sendFile(path.join(__dirname, '../client/dist/index.html'));
});

// Track active Docker processes and their stdout line buffers
const activeProcesses = {};
const stdoutBuffers = {};

io.on('connection', (socket) => {
  console.log('Client connected:', socket.id);

  socket.on('join-session', ({ sessionId }) => {
    socket.sessionId = sessionId;
    socket.join(sessionId);
    console.log(`Socket ${socket.id} joined session ${sessionId}`);

    if (activeProcesses[sessionId]) return; // already running

    const sessionPath = path.join(SESSIONS_DIR, sessionId);
    const containerName = `log-analyzer-${sessionId}`;
    const dockerArgs = [
      'run', '-i', '--rm',
      '--name', containerName,
      '-v', `${toHostPath(sessionPath)}:/logs:ro`,
      '-v', `${toHostPath(path.join(__dirname, '..', 'openrouter_key.txt'))}:/run/secrets/openrouter_key:ro`,
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true',
      'log-analyzer-ai-agent'
    ];

    console.log(`Starting agent for session ${sessionId}...`);
    const child = spawn('docker', dockerArgs);
    activeProcesses[sessionId] = child;
    stdoutBuffers[sessionId] = '';

    // ── stdout: line-buffered processing ─────────────────────────────
    child.stdout.on('data', (chunk) => {
      stdoutBuffers[sessionId] += chunk.toString();
      
      // Process complete lines
      let lines = stdoutBuffers[sessionId].split('\n');
      // Keep the last incomplete line in the buffer
      stdoutBuffers[sessionId] = lines.pop();

      for (const line of lines) {
        // Skip noise
        if (line.trim() === '' || 
            line.trim() === '?' || 
            line.includes('Log Analyzer Agent (type') ||
            line.includes('__TURN_END__')) {
          
          if (line.includes('__TURN_END__')) {
            io.to(sessionId).emit('turn-end');
          }
          continue;
        }

        // Skip "--- Commands executed ---" and numbered command lines from older builds
        if (line.includes('--- Commands executed ---') || /^\s+\d+\.\s/.test(line)) {
          continue;
        }

        io.to(sessionId).emit('agent-stdout', { text: line });
      }
    });

    // ── stderr: structured tool events ───────────────────────────────
    child.stderr.on('data', (chunk) => {
      const lines = chunk.toString().split('\n');
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const parsed = JSON.parse(line);
          if (parsed.tool === 'run_shell') {
            io.to(sessionId).emit('tool-result', {
              cmd: parsed.cmd,
              exit: parsed.exit,
              output: parsed.output || '',
            });
          }
        } catch (e) {
          if (line.includes('▸ run_shell:')) {
            const cmd = line.replace(/.*▸ run_shell:\s*/, '').trim();
            io.to(sessionId).emit('tool-start', { cmd });
          } else {
            console.error(`[${sessionId}]`, line);
          }
        }
      }
    });

    child.on('close', (code) => {
      console.log(`Session ${sessionId} exited (code ${code})`);
      io.to(sessionId).emit('session-closed');
      delete activeProcesses[sessionId];
      delete stdoutBuffers[sessionId];
      try {
        fs.rmSync(sessionPath, { recursive: true, force: true });
        console.log(`Cleaned up temp directory for session ${sessionId}`);
      } catch (e) {
        console.error(`Failed to clean up temp directory for session ${sessionId}:`, e.message);
      }
    });

    child.on('error', (err) => {
      console.error(`Session ${sessionId} spawn error:`, err.message);
      io.to(sessionId).emit('session-error', { message: err.message });
      delete activeProcesses[sessionId];
      delete stdoutBuffers[sessionId];
    });
  });

  socket.on('send-message', ({ sessionId, message }) => {
    const child = activeProcesses[sessionId];
    if (child && child.stdin.writable) {
      child.stdin.write(message + '\n');
    } else {
      socket.emit('session-error', { message: 'Session process not running' });
    }
  });

  socket.on('disconnect', () => {
    console.log('Client disconnected:', socket.id);
    if (socket.sessionId) {
      const sessionId = socket.sessionId;
      const child = activeProcesses[sessionId];
      if (child) {
        console.log(`Killing docker container for session ${sessionId}...`);
        child.kill();
        // Force stop the container by name immediately to release resources
        spawn('docker', ['stop', '-t', '0', `log-analyzer-${sessionId}`]);
      }
    }
  });
});

const PORT = 3001;
server.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
});
