#!/usr/bin/env bash
# One-time setup on a fresh Oracle Cloud Ubuntu 22.04/24.04 VM (Ampere A1 or x86).
# Run from the repository root:  bash deploy/oracle/setup.sh
set -euo pipefail

if ! command -v docker >/dev/null; then
  curl -fsSL https://get.docker.com | sudo sh
  sudo usermod -aG docker "$USER"
  echo "Docker installed. Log out and back in, then re-run this script."
  exit 0
fi

# Oracle images ship iptables rules that block 80/443 even when the VCN security list allows them.
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 80 -j ACCEPT
sudo iptables -I INPUT 6 -m state --state NEW -p tcp --dport 443 -j ACCEPT
if command -v netfilter-persistent >/dev/null; then sudo netfilter-persistent save; fi

cd "$(dirname "$0")"
if [ ! -f .env ]; then
  cp .env.example .env
  echo "Created deploy/oracle/.env - edit DOMAIN, FRONTEND_URL and ADMIN_TOKEN, then re-run."
  exit 0
fi

docker compose up -d --build
docker compose ps
echo "Benchmark this VM with:  docker compose exec backend python benchmark.py --device cpu --runs 20"
