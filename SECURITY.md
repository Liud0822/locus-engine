# Security & Privacy Policy

## Local Credentials & Network Safety

- Locus binds HTTP servers strictly to loopback (`127.0.0.1`).
- Player and observer URLs include per-run random Bearer tokens in the URL fragment (`#web=...`, `#observer=...`). **Never share running URLs or `connection.json` files.**
- Live model modes require explicit environment variables (`DEEPSEEK_API_KEY`). Without credentials, Locus never silently falls back to other providers or local CLI accounts.
- Never commit `.env` files, `*.sqlite` saves, `usage.sqlite`, or blind-test output directories.

## Reporting Security Issues

If you discover a security issue (such as prompt-injection bypassing ledger invariants, unauthorized state mutation, or credential leakage in logs/UI), please report it privately via GitHub Security Advisories rather than posting exploit details in a public issue.
