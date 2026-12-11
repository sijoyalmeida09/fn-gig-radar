# FN Gig Radar

24/7 Field Nation gig automation — local, private, zero AI tokens.

Monitors Gmail, Outlook, Yahoo, or Custom IMAP (or passwordless webhook ingest) for Field Nation gig notifications, scores and filters them in real time, pushes alerts to your phone, logs everything as Obsidian-compatible Markdown, and optionally connects via local MCP or guarded stealth automation.

## Quickstart (Windows, macOS, Linux)

```bash
git clone https://github.com/YOUR_USERNAME/fn-gig-radar.git
cd fn-gig-radar
```

**macOS / Linux:**
```bash
./setup.sh
```

**Windows (PowerShell):**
```powershell
.\setup.ps1
# or manually:
npm install; npm test; npm start
```

Opens the dashboard at `http://localhost:3847` (bound to `127.0.0.1` by default for security).

## Optional Local Enhancements (100% Free)

1. **Passwordless Email Ingest (No Email Password):** Use `POST /api/gigs/ingest` with your `X-API-Key` (found via `GET /api/config/api-key`) from Gmail Apps Script, n8n, or Make.
2. **Local MCP Server:** Run `npm run mcp` to expose your pipeline (`get_status`, `list_gigs`, `get_schedule`, `accept_gig`, `request_work_order`) via stdio JSON-RPC 2.0.
3. **Stealth Browser Connector (Field Nation):**
   ```bash
   npm run install-stealth
   ```
   Protected by Safe Mode (dry-run by default), randomized 2–4 min cooldowns, daily action/login caps, circadian quiet hours, and an automatic challenge circuit breaker.
4. **Lightweight Local LLM Triage (Ollama):**
   ```bash
   ollama pull qwen2.5:1.5b
   ```
   Enable via `POST /api/llm/config` (`{"enabled":true,"model":"qwen2.5:1.5b"}`) for fast local offer evaluation & email fallback when away.

## What it does

1. Connects to your Yahoo Mail via IMAP (app-specific password, never your main password)
2. Watches for Field Nation notification emails every 60 seconds
3. Parses each email to extract: pay, pay type, location, buyer, schedule, work order link
4. Runs every gig through a rules engine (min pay, max distance, blocked buyers, work type filters)
5. Scores each gig 0–100 based on configurable weighted criteria
6. Deduplicates — the same work order never shows twice, even across restarts
7. Sends push alerts via [ntfy.sh](https://ntfy.sh) (free, no account) for high-scoring gigs
8. Logs every gig as a Markdown file with YAML frontmatter — open the folder in Obsidian for a searchable gig database
9. All credentials encrypted on disk. Zero data leaves your machine except IMAP and optional alerts.

## Dashboard

The web dashboard at `http://localhost:3847` provides:

- **Setup wizard** — walks through Yahoo Mail connection (with test), filter rules, alert configuration, and log folder
- **Live gig feed** — all scanned gigs with score, filter status, pay, location, and direct Field Nation links
- **Filter views** — toggle between All / Matched / Filtered tabs
- **Buyer intelligence** — auto-tracks buyer frequency and average pay
- **Activity log** — poll history with timing, email counts, and errors
- **Start / Pause / Scan Now** — one-click controls for the email scanner
- **Load demo gigs** — 8 realistic mock gigs for testing without waiting for real emails

## Architecture

```
fn-gig-radar/
├── src/
│   ├── server.js          Express server, security headers, API routes
│   ├── db.js              SQLite (better-sqlite3) + AES-256 encrypted config
│   ├── email-parser.js    Field Nation email HTML → structured gig data
│   ├── rules-engine.js    Scoring (0–100) + hard filters
│   ├── imap-poller.js     Multi-provider IMAP watcher (Gmail/Outlook/Yahoo/Custom)
│   ├── fn-connector.js    Guarded stealth Field Nation connector (Safe Mode + circuit breaker)
│   ├── mcp-server.js      Local stdio MCP server (JSON-RPC 2.0, zero extra deps)
│   ├── local-llm.js       Optional Ollama local LLM triage/fallback
│   ├── alerts.js          ntfy.sh + Telegram push notifications
│   ├── obsidian-logger.js Markdown gig log writer
│   └── mock-data.js       8 realistic test gig emails
├── public/
│   └── index.html         Single-file dashboard SPA (no build step)
├── test/
│   └── e2e.test.js        47-test isolated end-to-end suite
├── .github/workflows/     GitHub Actions CI (Node 18, 20, 22)
├── setup.sh               macOS/Linux one-command install + launch
├── setup.ps1              Windows PowerShell one-command install + launch
├── package.json
├── LICENSE
├── CHANGELOG.md
└── README.md
```

**Stack:** Node.js, Express, better-sqlite3, imapflow, cheerio. Zero build step. No Python. No Docker required. No LLM tokens.

## Filter rules

Configure via the dashboard or directly in SQLite:

| Rule | Default | Description |
|------|---------|-------------|
| Minimum pay | $0 | Reject gigs below this amount |
| Max distance | 9999 mi | Reject gigs farther than this from your ZIP |
| Home ZIP | (none) | Your base location for distance calc |
| Blocked buyers | [] | Buyer names to always reject |
| Preferred buyers | [] | Buyer names that get a score boost |
| Work types exclude | [] | Reject gigs matching these types |
| Alert threshold | 60 | Only alert for gigs scoring above this |

## Scoring

Each gig scores 0–100 from weighted criteria:

| Factor | Weight | How it works |
|--------|--------|-------------|
| Pay | 40% | $0 = 0 pts, $500+ = 100 pts, linear |
| Distance | 20% | 0 mi = 100 pts, 200+ mi = 0 pts |
| Buyer rep | 15% | Preferred buyers score 90, others 50 |
| Urgency | 15% | Same-day = 100, next-day = 80, this week = 50 |
| Type match | 10% | Included types = 100, others = 50 |

## Alerts

**ntfy.sh** (recommended): Install the [ntfy app](https://ntfy.sh) on your phone, pick a topic name (e.g., `my-fn-alerts`), enter it in the dashboard. Free, no account, no API key.

**Telegram**: Create a bot via [@BotFather](https://t.me/botfather), get your chat ID, enter both in the dashboard.

## Running 24/7

**macOS:** `nohup npm start > /dev/null 2>&1 &` or use a LaunchAgent plist.

**Linux:** Create a systemd service:
```
[Unit]
Description=FN Gig Radar
After=network.target

[Service]
WorkingDirectory=/path/to/fn-gig-radar
ExecStart=/usr/bin/node src/server.js
Restart=always

[Install]
WantedBy=multi-user.target
```

**Windows:** Use `pm2` or run as a Windows Service with `node-windows`.

## Running tests

```bash
npm test
```

Runs the full end-to-end suite: email parsing, scoring, filtering, deduplication, database, Obsidian logging, and all API endpoints.

## Privacy

- All data stays on your machine
- Credentials are AES-256 encrypted on disk
- Yahoo connection uses app-specific passwords (never your main password)
- The only outbound connections: Yahoo IMAP (to read email) and ntfy.sh/Telegram (optional alerts)
- No analytics, no telemetry, no cloud dependencies

## License

MIT
