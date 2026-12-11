#!/usr/bin/env bash
set -euo pipefail

echo ""
echo "  ┌───────────────────────────────────────────┐"
echo "  │                                           │"
echo "  │   FN Gig Radar — setup                    │"
echo "  │                                           │"
echo "  └───────────────────────────────────────────┘"
echo ""

# Check Node.js
if ! command -v node &>/dev/null; then
  echo "  Node.js not found. Install it from https://nodejs.org (v18+)"
  exit 1
fi

NODE_VERSION=$(node -v | sed 's/v//' | cut -d. -f1)
if [ "$NODE_VERSION" -lt 18 ]; then
  echo "  Node.js v18+ required (found v$(node -v))"
  exit 1
fi
echo "  ✓ Node.js $(node -v)"

# Install dependencies
if [ ! -d "node_modules" ]; then
  echo "  Installing dependencies..."
  npm install --silent 2>/dev/null
else
  echo "  ✓ Dependencies installed"
fi

# Create data directory
mkdir -p data
echo "  ✓ Data directory ready"

echo ""
echo "  Setup complete. Starting FN Gig Radar..."
echo ""

# Launch
exec node src/server.js
