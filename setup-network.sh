#!/bin/bash
# setup-network.sh — Restrict the agent container to OpenRouter egress only.
#
# Run ONCE on the host after `docker compose up -d`.
# Requires: iptables, dig/nslookup.

set -euo pipefail

NETWORK="log-analyzer-ai_agent-net"
CHAIN="DOCKER-USER"

# Resolve OpenRouter IPs (may be multiple)
OR_IPS=$(dig +short openrouter.ai | grep -E '^[0-9]')

if [ -z "$OR_IPS" ]; then
  echo "ERROR: Could not resolve openrouter.ai" >&2
  exit 1
fi

echo "Resolved openrouter.ai to: $OR_IPS"

# Get the bridge interface for our network
IFACE=$(docker network inspect "$NETWORK" -f '{{.Options.com.docker.network.bridge.name}}' 2>/dev/null || true)
if [ -z "$IFACE" ]; then
  # Fallback: find the interface by network ID
  NET_ID=$(docker network inspect "$NETWORK" -f '{{.Id}}' | head -c 12)
  IFACE="br-${NET_ID}"
fi

echo "Bridge interface: $IFACE"

# Flush any previous rules we added (idempotent re-runs)
iptables -L "$CHAIN" --line-numbers -n 2>/dev/null | \
  grep "log-analyzer" | awk '{print $1}' | sort -rn | \
  while read num; do iptables -D "$CHAIN" "$num"; done 2>/dev/null || true

# Allow established/related (return traffic)
iptables -I "$CHAIN" -i "$IFACE" -m state --state ESTABLISHED,RELATED \
  -m comment --comment "log-analyzer: allow return traffic" -j ACCEPT

# Allow DNS (needed for initial resolution)
iptables -I "$CHAIN" -i "$IFACE" -p udp --dport 53 \
  -m comment --comment "log-analyzer: allow DNS" -j ACCEPT
iptables -I "$CHAIN" -i "$IFACE" -p tcp --dport 53 \
  -m comment --comment "log-analyzer: allow DNS" -j ACCEPT

# Allow outbound HTTPS to OpenRouter IPs only
for ip in $OR_IPS; do
  iptables -I "$CHAIN" -i "$IFACE" -p tcp --dport 443 -d "$ip" \
    -m comment --comment "log-analyzer: allow OpenRouter" -j ACCEPT
done

# Drop everything else from this bridge
iptables -A "$CHAIN" -i "$IFACE" \
  -m comment --comment "log-analyzer: default deny" -j DROP

echo "Firewall rules applied. Agent can only reach openrouter.ai:443."
iptables -L "$CHAIN" -n --line-numbers | head -20
