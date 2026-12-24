# Setup guide

Two n8n workflows, a HubSpot account (Free CRM is enough), and optionally a GoHighLevel sub-account and a Telegram bot. Exports contain placeholders; credentials are not included.

## HubSpot
1. A deal pipeline whose first stage is "New". Note the internal pipeline and stage IDs.
2. Contact property `telegram_id`: single-line text, unique values.
3. Contact property for the lead channel: dropdown with the values `Website`, `Telegram`, `GHL` (case matters). Its internal name goes into `leadChannelProperty`. Here it is `lead_chanel`, exactly as it was created: HubSpot does not allow renaming an internal name.
4. A private app that can read and write contacts and deals and create tasks and notes. Put its token into an n8n HubSpot App Token credential, never into this repository.

## n8n
1. Import `workflows/error-alert.json` and `workflows/realty-lead-sync.json`. Both arrive inactive.
2. Re-select the credentials: HubSpot App Token, Telegram API, and a Header Auth credential for GoHighLevel (`Authorization: Bearer <Private Integration token>`).
3. Fill in `src/config.js` (in `closedStages` list the stages that end a deal in your pipeline), run `node scripts/build_code_nodes.js "Clean and check lead"` and the same command with `"Decide: new or known"`, and paste each output into the node of that name. Do not commit your real IDs.
4. In both webhook nodes check the path and keep the response mode "Using Respond to Webhook node": the form gets its answer from "Answer the form", GoHighLevel from "Answer GoHighLevel"; in "Website form" replace `https://YOUR_SITE` in the allowed origins.
5. In "Format alert" set `ALERT_CHAT_ID` to the Telegram chat that receives failures. While it is empty, no alert is sent. Emails and phone numbers starting with `+` are masked in the alert text.
6. **Publish the error workflow first**, then choose it as the error workflow in the settings of the main one. n8n may refuse an error workflow that is not published.
7. Publish the main workflow.
8. n8n keeps the data of past runs, including names and phones. Set how long it is stored on your server (`EXECUTIONS_DATA_MAX_AGE`), or turn off saving successful runs in the workflow settings.
9. Keep n8n behind one proxy that sets `X-Forwarded-For` itself. The rate limit uses the last address in that header.

Webhook paths: `realty-viewing-request` (website form) and `realty-ghl-lead` (GoHighLevel).

## Website form
Replace the placeholder webhook address in `site/wordpress-block.html` and paste the file into a Custom HTML block, or use `site/viewing-request.html` as a separate page. The styles apply only inside the form's own wrapper. If you edit the script, do not use `&&` in it: WordPress replaces the sign with an HTML entity and the form stops working. A test checks this. Keep the hidden field `hr_ref2`: the workflow drops any request where it is filled in.

## GoHighLevel (optional)
One workflow: trigger **Contact tag**, filter "Tag added: `hubspot_sync`"; action **Webhook** (the ordinary one, not Custom webhook), POST to `https://YOUR_N8N/webhook/realty-ghl-lead`. No secret is needed: n8n uses only the contact ID and reads the contact back through the API.

## Checks
- `node tests/run_tests.js` runs everything offline, before or after you fill in `src/config.js`.
- Then send one lead per channel and repeat one of them from another channel. Expect one contact, one deal, one task and a note. Also send the form with a short phone: it must ask for a correction and create nothing.
- HubSpot may create a company from the email domain by itself. This is an account setting, not part of the workflow.
