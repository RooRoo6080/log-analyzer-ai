# Log Analyzer Agent

A sandboxed LLM agent that answers natural-language questions about
Terraform/CI log files. Runs in Docker, uses OpenRouter, exposes only
read-only shell commands to the model.

## Quick start

```bash
# 1. Put your OpenRouter API key in a file
echo "sk-or-..." > openrouter_key.txt

# 2. Put logs to analyze in ./sample-logs/
mkdir -p sample-logs
cp /path/to/your/terraform/*.log sample-logs/

# 3. Build & run
docker compose run --rm agent "What errors occurred in the last plan?"
```

Interactive mode (REPL):

```bash
docker compose run --rm agent
```

## Point at different logs

Change the volume mount in `docker-compose.yml`:

```yaml
volumes:
  - /your/actual/logs:/logs:ro
```

Or override at runtime:

```bash
docker compose run --rm -v /path/to/logs:/logs:ro agent "summarize failures"
```

## Change the model

Edit `config.json`:

```json
{
  "model": "deepseek/deepseek-chat-v3-0324",
  "temperature": 0.2,
  "max_tokens": 2048
}
```

Any model on [OpenRouter](https://openrouter.ai/models) works.

## Egress firewall (production)

After `docker compose up -d`, lock egress to OpenRouter only:

```bash
sudo bash setup-network.sh
```

This adds iptables rules so the container can only reach `openrouter.ai:443`.
Requires Linux with iptables. On macOS (Docker Desktop), the VM handles
networking differently — the read-only mount + dropped caps are still enforced.

## What NOT to loosen

| Setting | Why it matters |
|---|---|
| `-v ...:/logs:ro` | Prevents any write to your logs, even if the blocklist misses something |
| `read_only: true` | Immutable container filesystem |
| `cap_drop: ALL` | No privilege escalation |
| `setup-network.sh` | Without it, a prompt-injection could exfiltrate log data |
| Path check in `agent.py` | Blocks `../../etc/passwd` style escapes |

## Architecture

```
Host
 └── docker compose run
      ├── read-only rootfs (tmpfs /tmp, noexec)
      ├── /logs:ro bind mount
      ├── /run/secrets/openrouter_key (mounted file, not env var)
      ├── cap_drop=ALL, no-new-privileges
      ├── 256MB memory, 0.5 CPU, 64 PIDs
      └── agent.py
           ├── REPL / CLI
           ├── OpenRouter chat (via curl)
           └── run_shell tool
                ├── blocklist (binaries, flags, redirects)
                ├── path check (must stay under /logs)
                ├── 10s timeout
                └── 8000 char output cap
```
