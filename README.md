# Multi-Source Lead Sync to HubSpot

**n8n + HubSpot CRM + GoHighLevel + Telegram Bot.** Leads from a website form, a Telegram bot and GoHighLevel land in HubSpot once per person, with the lead channel, an owner, a deal and a call-back task.

![n8n](https://img.shields.io/badge/n8n-workflows-EA4B71?logo=n8n&logoColor=white)
![HubSpot](https://img.shields.io/badge/HubSpot-CRM-FF7A59?logo=hubspot&logoColor=white)
![GoHighLevel](https://img.shields.io/badge/GoHighLevel-CRM-1F9D55)
![Telegram](https://img.shields.io/badge/Telegram-Bot%20API-26A5E4?logo=telegram&logoColor=white)
![Status](https://img.shields.io/badge/status-working%20demo-success)

![Cover](docs/screenshots/cover.png)

> **Working demo · Synthetic data.** Built for a fictional real-estate agency, "Harbor Realty". Workflow exports contain placeholders instead of IDs, and no credentials are included.

---

The same person fills in the website form, then writes in Telegram. Without a duplicate check the CRM gets two contacts and two deals, and nobody knows who should call.

## At a glance

| | |
|---|---|
| **Business outcome** | One person is one contact and one open deal. New leads go to the agents in turn, each with a task "Call back within 5 minutes". A repeat inquiry becomes a note on the open deal. |
| **Core business rules** | Match by email, phone or Telegram ID · the first lead channel is kept, later channels become notes · a repeat inquiry goes to the open deal, a closed deal allows a new one · typed details are never saved to an existing contact · keys that point to different contacts create a review task, nothing is merged automatically. |
| **Measured live** | Website, GoHighLevel and Telegram leads each became a contact, a deal and a task in 3 to 4 s · on the screen recording the new deal is on the HubSpot board 6.5 s after the click on the form, page refresh included · two new leads in a row went to two different agents · one person who came through the form, Telegram and GoHighLevel ended up as 1 contact, 1 deal and 2 notes · the same person writing again from another channel, with the email in capitals and the phone in another format, produced a note and no duplicate · conflicting details became a review task, nothing was merged · a wrong phone in the form got a clear message instead of "Thank you" · malformed requests were refused without a failed run · a simulated HubSpot failure sent an alert to Telegram. |
| **Safety by design** | The GoHighLevel webhook body is not trusted: n8n reads the contact back through the API and checks the sub-account and the tag · the bot's reply never shows whether a person is in the CRM · a name, phone or email typed by a stranger, in any of the three channels, is never saved to someone's contact · a hidden field and a rate limit on the form · an oversized or malformed request cannot hang or crash the run · a failed run sends a Telegram alert, at most 5 in 10 minutes, with emails and phone numbers masked. |
| **Quality evidence** | 148 offline checks with `node tests/run_tests.js`, no dependencies. They cover the rules and also run the exported workflow JSON against a simulated HubSpot. After the live test I had the code attacked in a security review; the fixes from it are covered by these checks and have not been through a second live run. |
| **Start reading here** | [`src/config.js`](src/config.js) → [`src/dedupe_core.js`](src/dedupe_core.js) → [`tests/run_tests.js`](tests/run_tests.js) → [`workflows/realty-lead-sync.json`](workflows/realty-lead-sync.json) → [`docs/SETUP.md`](docs/SETUP.md) |

## How it works

1. **Three inputs, one format.** A web form, a Telegram bot and a GoHighLevel tag each start the same n8n workflow.
2. **Clean.** Lower-case email, phone in international format, Telegram ID, name and message. The form says "Thank you" when the lead is accepted; otherwise it explains what to correct. A bot that fills in the hidden field also sees "Thank you", so it does not learn that it was stopped.
3. **Find.** One HubSpot search by all the keys the lead has.
4. **Decide.** New person, known person, no contact details yet, or conflicting keys.
5. **Write.** Contact, deal in the "New" stage and task, or a note on the open deal.
6. **Alert.** If a step fails after its retries, a separate workflow handles the failure and can message the team in Telegram.

```mermaid
flowchart LR
    W[Website form] --> C
    T[Telegram bot] --> C
    G[GoHighLevel<br/>tag hubspot_sync] --> R[Read contact back via API<br/>second try if busy] --> C
    C -->|accepted or what to correct| W
    C[Clean and check] --> F[Find in HubSpot<br/>email, phone, Telegram ID]
    F --> D{New or known?}
    D -->|new| N[Contact + deal + task]
    D -->|known, open deal| O[Note on the deal]
    D -->|known, no open deal| P[New deal + task]
    D -->|keys conflict| V[Review task]
    D -->|Telegram, no phone| A[Bot asks for a phone]
    C -. a step fails .-> E[Error alert workflow]
    F -. a step fails .-> E
```

| What comes in | What happens in HubSpot |
|---|---|
| New lead from the website | Contact (channel Website), deal, call-back task |
| New GoHighLevel contact with the tag | Contact (channel GHL), deal, call-back task |
| The same person from another channel | Note on the open deal, no new contact or deal |
| A known person whose deal is closed | New deal and task on the same contact |
| Email of one contact, phone of another | Review task linked to both contacts |
| Telegram message without a phone from an unknown user | Nothing yet: the bot asks for a name and phone |
| Name and phone typed in Telegram, the person is known | Note on the open deal with the details to confirm; the name, phone and email on the contact stay as they are |
| "Share my phone" pressed in Telegram | The chat is linked to the contact, so later messages need no phone |
| Form with an incomplete phone and no email | Nothing: the visitor is asked to correct it |
| Form filled in by a bot | Nothing |

## Screenshots

| What it does | From form to HubSpot in seconds |
|---|---|
| ![What it does](docs/screenshots/01_What_It_Does.png) | ![From form to HubSpot](docs/screenshots/02_Seconds_To_HubSpot.png) |
| **One person, one record** | **New leads go to agents in turn** |
| ![One person, one record](docs/screenshots/03_One_Person_One_Record.png) | ![Agents in turn](docs/screenshots/04_Agents_In_Turn.png) |
| **Clear rules, no guessing** | **Under the hood** |
| ![Clear rules](docs/screenshots/05_Clear_Rules.png) | ![Under the hood](docs/screenshots/06_Under_The_Hood.png) |
| **Built to extend** | |
| ![Built to extend](docs/screenshots/07_Built_To_Extend.png) | |

## Decisions and trade-offs

| Decision | Why I chose it |
|---|---|
| **One-way sync into HubSpot** | HubSpot stays the single place for sales work, and records cannot loop between two CRMs. |
| **Contacts with an email are created with upsert** | HubSpot search lags by a few seconds. Upsert by email prevents a duplicate contact even when two requests arrive together. |
| **GoHighLevel sends only a signal** | The ordinary Webhook action is enough and is not a premium action. n8n reads the contact itself, so a forged request cannot write data. |
| **Typed details are not proof** | Anyone can type another person's phone. Only a number shared through Telegram's own button may fill in empty fields or link a chat. Everything else, including GoHighLevel contacts that came from a public form, goes to the note for the agent to confirm. The only fields a typed lead can fill are an empty owner and an empty lead channel. |
| **A new contact is saved in two steps** | The first step sends only the email and learns whether the contact is new. The rest is filled in only for a new one, so a contact the search has not indexed yet is not overwritten. |
| **Conflicts go to a person** | Merging two contacts automatically is hard to undo. |
| **Rules live in plain functions** | The same code is tested offline and copied into the n8n Code nodes by a script, and a test checks that they match. |

## Limits and what I would change first

- Phones already stored in HubSpot in another format are not matched. For a client I would normalize the existing records first.
- Two requests from one person within a few seconds can still create a second deal, because HubSpot search is not instant. If they left only a phone, they can also create a second contact: the protection by upsert needs an email. The same applies if HubSpot saves a record but its reply is lost and the step is retried.
- If the reply to the first save of a new contact is lost, the contact can stay with only an email. The name and phone are still in the deal and the task.
- Anyone can still leave a request with another person's phone, as on any public form. It becomes a note or a task for the agent, marked with what to confirm.
- The rate limit is soft: it is kept in n8n, not at the server edge, and requests sent at the same moment can pass it. Requests without a valid phone or email are refused but not counted, and made-up GoHighLevel IDs still cost one API call each. It relies on the last address in `X-Forwarded-For`, so n8n must stand behind one trusted proxy.
- If GoHighLevel does not answer twice in a row, the run fails with an alert and the contact has to be sent again.
- Phone rules are tuned for North American numbers. A client version would use libphonenumber.
- Owners take turns in the order of the config list. There are no working hours, workloads or areas yet; leads that arrive at the same second can go to the same owner.

## Tech stack

n8n · HubSpot CRM API v3 · GoHighLevel (contacts, workflows, API) · Telegram Bot API · JavaScript (n8n Code nodes, offline tests) · HTML form for any site or WordPress

## What's in this repository

```
src/
  config.js                Everything that changes per client
  dedupe_core.js           Cleaning, matching and decision rules, HubSpot request bodies
scripts/
  build_code_nodes.js      Builds the n8n Code nodes from src/
tests/
  run_tests.js             Offline test runner
  fake_hubspot.js          Simulated HubSpot API
  workflow_runner.js       Runs the exported workflow JSON offline
workflows/
  realty-lead-sync.json    Main workflow
  error-alert.json         Failure alert
site/
  viewing-request.html     Form as a full page
  wordpress-block.html     The same form as one WordPress HTML block
docs/
  SETUP.md                 Import and configuration guide
  screenshots/             Portfolio slides (synthetic data)
```

## How it extends to your business

Extensions I would build for a real client, **not part of this project**: more channels through the same input format, lead-source reports, junk filtering before the CRM, other CRMs.

## My role

I designed the duplicate rules and the lead flow, set up the HubSpot pipeline and fields, and built the n8n workflows, the GoHighLevel trigger, the web form and the offline tests.

I built it with Claude Code as my pair programmer. The requirements, business rules, design decisions and testing are mine.

---

*This repository is a portfolio showcase. See [LICENSE](LICENSE).*
