# FN Gig Radar — project context for Claude Code

## What this is
A local-first, zero-token Field Nation gig automation app. Monitors Yahoo Mail
via IMAP for FN notification emails, parses them, scores/filters gigs, sends
push alerts, logs to Obsidian-compatible Markdown, and shows a localhost dashboard.

## Stack (do not change)
- Node.js 18+ (single process, no clustering)
- Express 5 (wildcard routes use `/{*path}` not `*`)
- better-sqlite3 (WAL mode, data/fn-radar.db)
- imapflow (Yahoo IMAP with app-specific passwords)
- cheerio (email HTML parsing)
- Vanilla HTML/CSS/JS dashboard (public/index.html, no build step, no React)
- No TypeScript. No Docker required. No Python.

## File map
- src/server.js      — Express routes + startup
- src/db.js          — SQLite schema, config CRUD, encryption, gig/buyer queries
- src/email-parser.js — Field Nation email HTML → structured gig object
- src/rules-engine.js — scoring (0–100) + hard filter rules
- src/imap-poller.js  — Yahoo IMAP poll loop, calls parser → rules → alerts → logger
- src/alerts.js       — ntfy.sh + Telegram push notifications
- src/obsidian-logger.js — Markdown gig file writer with YAML frontmatter
- src/mock-data.js    — 8 realistic test gig emails + ingestMockGigs()
- public/index.html   — full dashboard SPA (setup wizard + live feed + controls)
- test/e2e.test.js    — 36-test end-to-end suite
- setup.sh            — one-command bootstrap

## SQLite schema (data/fn-radar.db)
- gigs: id, work_order_id (UNIQUE), title, pay_amount, pay_type, location_city/state/zip, buyer_name, work_type, schedule_date/time, work_order_url, score, status, filter_result, filter_reason, raw_email_subject, created_at, updated_at, alerted_at, logged_at
- buyers: name (PK), avg_pay, gig_count, notes, priority, created_at, updated_at
- config: key (PK), value (JSON-stringified)
- poll_log: id, polled_at, emails_found, new_gigs, errors

## API routes
- GET  /api/status — full system status
- GET  /api/config — all config (passwords masked)
- POST /api/config/yahoo — save email + app password, test connection
- POST /api/config/yahoo/test — test IMAP connection
- GET  /api/config/rules — current filter rules
- POST /api/config/rules — save filter rules
- POST /api/config/alerts — save alert config (ntfy topic, telegram)
- POST /api/config/obsidian — save log folder path
- GET  /api/config/is-setup — boolean check
- POST /api/poller/start — start IMAP poll loop
- POST /api/poller/stop — stop poll loop
- POST /api/poller/poll-now — single immediate poll
- GET  /api/gigs?limit=N&offset=N&filter=matched|filtered — gig list
- GET  /api/gigs/stats — aggregate stats
- GET  /api/buyers — buyer list
- POST /api/buyers/:name/notes — save buyer notes + priority
- POST /api/alerts/test — send test alert
- POST /api/mock/ingest — ingest 8 demo gigs
- GET  /api/logs — recent poll log + log folder stats

## Rules
1. Never break existing tests. Run `npm test` before finishing.
2. Never add a build step or bundler to public/index.html.
3. All credentials stay encrypted on disk (db.encrypt/db.decrypt).
4. Every new feature gets at least 2 tests added to test/e2e.test.js.
5. Keep all dashboard UI in the single public/index.html file.
6. Express 5: wildcard catch-all is `/{*path}`, never `*`.
7. Commit message format: "feat: description" or "fix: description".
8. No new npm dependencies without a strong reason. Prefer Node built-ins.
