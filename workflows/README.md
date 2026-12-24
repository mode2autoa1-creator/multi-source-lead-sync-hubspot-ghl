# n8n workflows (sanitized export)

- `realty-lead-sync.json`: the main workflow. Website form, Telegram bot and GoHighLevel in, HubSpot out.
- `error-alert.json`: runs when the main workflow fails and sends a Telegram message.

Credential and account IDs are replaced with `YOUR_...` placeholders, and both files are inactive. The Code nodes are built from `src/` with `scripts/build_code_nodes.js`; the tests check that they match. Setup: [docs/SETUP.md](../docs/SETUP.md).
