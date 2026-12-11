# FN Gig Radar — Windows one-command setup
$ErrorActionPreference = "Stop"

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js 18+ is required. Install from https://nodejs.org"
  exit 1
}

Write-Host "Installing npm dependencies..."
npm install

Write-Host "Running test suite..."
npm test

Write-Host "Starting FN Gig Radar..."
npm start
