# Log Analyzer AI: Technical Guide & Deployment Manual

A sandboxed, LLM-powered agent designed to answer natural-language questions about Terraform and CI log files. It uses a deterministic shell as its only tool, citing precise files and line numbers for every claim.

This repository consists of:
1. **The Sandbox Agent Container**: A secure, stripped-down Alpine Linux image containing core POSIX utilities (`grep`, `awk`, `sed`, etc.) and a Python agent wrapper (`agent.py`).
2. **The Web Orchestrator**: A Node.js Express server + React frontend that manages the multi-tab interface, log uploads, and sandbox container lifecycles.

---

## 1. Quick Start (Development)

### Prerequisites
- Docker Engine installed.
- An OpenRouter API key.

### Setup and Start
1. Create a file named `openrouter_key.txt` in the root directory and paste your OpenRouter API key:
   ```bash
   echo "sk-or-..." > openrouter_key.txt
   ```
2. Install dependencies:
   ```bash
   npm install
   ```
3. Build the core sandbox agent image:
   ```bash
   docker build -t log-analyzer-ai-agent .
   ```
4. Start both the Node backend and React frontend concurrently:
   ```bash
   npm start
   ```
5. Open your browser to **[http://localhost:5173](http://localhost:5173)** to access the dashboard.

---

## 2. Using the Sandbox Agent Alone (No Orchestrator)

If you do not want to use the web application wrapper and want to run the sandbox agent directly from your terminal or script:

### Build the Image
```bash
docker build -t log-analyzer-ai-agent .
```

### Run in Interactive CLI Mode
```bash
docker run -it --rm \
  -v /path/to/your/logs:/logs:ro \
  -v ./openrouter_key.txt:/run/secrets/openrouter_key:ro \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  log-analyzer-ai-agent
```

### Run with a Direct Question
```bash
docker run --rm \
  -v /path/to/your/logs:/logs:ro \
  -v ./openrouter_key.txt:/run/secrets/openrouter_key:ro \
  --cap-drop=ALL \
  --security-opt=no-new-privileges:true \
  log-analyzer-ai-agent "Which resources failed during the apply step?"
```

---

## 3. Custom Orchestration (Integrating Into Other Contexts)

If you wish to integrate the `log-analyzer-ai-agent` sandbox container into a custom orchestrator (e.g., a Python backend, Go service, or Slack bot), the container exposes a simple **STDIO stream interface**:

### Integration Protocol
1. **Spawn**: Start the container with interactive `stdin` open (`docker run -i ... log-analyzer-ai-agent`).
2. **Write**: Write the user's question to the container's `stdin` (terminated by a newline `\n`).
3. **Read Agent Output (stdout)**:
   - Capture `stdout` text and stream it to your end-user.
   - Stop reading when you receive the line `__TURN_END__`.
4. **Read Tool Output (stderr)**:
   - When the agent invokes its tool, it prints a line to `stderr`:
     `▸ run_shell: <command>`
   - When the tool completes or gets blocked, the agent prints a single-line JSON log to `stderr`:
     `{"tool": "run_shell", "cmd": "<command>", "exit": <exit_code>, "output": "<first_2000_chars_of_output>"}`
   - Use these events to display live execution metrics (like collapsible "Command executed" dropdowns) in your UI.

---

## 4. Architecture and Data Flow

```
User App (React) ◄──► Web Server (Node.js) 
                         │
                         ├──► Writes uploaded logs to Host OS `/tmp/log-analyzer-sessions/<session-id>/`
                         ├──► Spawns container via host Docker socket
                         │       docker run --name log-analyzer-<session-id>
                         │       -v /tmp/log-analyzer-sessions/<session-id>:/logs:ro
                         │
                         └──► Disconnect/Teardown
                                 ├──► docker stop -t 0 log-analyzer-<session-id>
                                 └──► Wipes host `/tmp/log-analyzer-sessions/<session-id>/`
```

### Q&A: Can we mount files without saving them to the host?
**No.** Bind mounts require a path that exists on the host filesystem. Docker does not support mounting memory streams or raw socket buffers directly as directories or files. 

To keep the host filesystem clean:
- Log files are stored in `/tmp/log-analyzer-sessions` (which resides in memory or transient storage on most Linux systems).
- The web app automatically deletes this session folder immediately when the user disconnects or closes the tab.

---

## 5. Security Model & Safeguards

The sandbox container has layers of safety to prevent malicious queries:
- **Immutable Log Volume**: Mounted with `:ro` (read-only). The files cannot be deleted, modified, or overwritten, even if the agent is injected.
- **Rootless/Capability Limits**: Spawned with `--cap-drop=ALL` and `--security-opt=no-new-privileges:true`. No root privilege escalation is possible.
- **Python-level Validator Blocklist**:
  - **Banned Binaries**: `cat`, `rm`, `mv`, `cp`, `wget`, `curl`, `ssh`, `python`, `sh`, `bash`, `pip`, etc.
  - **Banned Flags**: `-delete`, `-exec`, `-fprintf`, `--write`, `-w`.
  - **Escape Prevention**: Any path that attempts to escape `/logs` or `/dev/null` (e.g. using `../../`) is immediately blocked.
  - **Redirection Prevention**: File outputs using `>` or `>>` are blocked.
- **Strict Resources**: Memory is capped at `256m`, CPU is limited to `0.5`, PIDs are capped at `64`.

---

## 6. Enterprise Container Deployment

To run the full multi-user web orchestrator in a production environment:

1. **Build Sandbox Agent Image**:
   ```bash
   docker build -t log-analyzer-ai-agent .
   ```
2. **Build and Run Orchestrator**:
   Use the provided `docker-compose.yml` to package and run the Node/React application:
   ```bash
   docker compose up --build -d
   ```
   *Note: The orchestrator mounts `/var/run/docker.sock` to enable Docker-outside-of-Docker container spawning.*
