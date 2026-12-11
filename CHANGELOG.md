# Changelog

## v1.0.0
- Multi-provider IMAP auto-detection (Gmail, Outlook, Yahoo, Custom IMAP)
- Passwordless webhook ingest (`POST /api/gigs/ingest`) with API key rotation
- Auto-accept rule threshold (`auto_accept_enabled`, `auto_accept_min_score`)
- Pipeline dashboard: Accepted Earnings, Accepted, Pending, Today (24h), Schedule tab
- Security hardening: `127.0.0.1` binding, security headers, XSS-safe rendering, graceful shutdown
- Responsive mobile layout, dark mode toggle, live scan timer, offline health banner
- GitHub Actions CI workflow (Node 18, 20, 22)

## v0.1.0
- Initial MVP: Yahoo IMAP poller, regex/cheerio email parser, scoring & rules engine, SQLite storage, ntfy/Telegram alerts, Obsidian Markdown logger, 36 e2e tests
