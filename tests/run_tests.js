// Offline tests: no network, no dependencies. Run: node tests/run_tests.js
const fs = require('fs');
const path = require('path');
const core = require('../src/dedupe_core.js');
const baseConfig = require('../src/config.js');
const { FakeHubSpot } = require('./fake_hubspot.js');

let fail = 0;
let count = 0;
const ok = (cond, label) => { count += 1; console.log(cond ? 'ok  ' : 'FAIL', label); if (!cond) fail += 1; };
const throwsErr = (fn) => { try { fn(); return false; } catch (e) { return true; } };

// Test configuration: the repository config with test IDs instead of placeholders.
const cfg = JSON.parse(JSON.stringify(baseConfig));
cfg.hubspot.pipelineId = 'default';
cfg.hubspot.stages.new = 'stage_new';
cfg.hubspot.owners = ['owner_1'];
cfg.ghl.locationId = 'loc_1';
const NOW = Date.parse('2026-12-24T10:00:00Z');

// ---------- normalization ----------
ok(core.normalizeEmail('  Anna.Petrova@Example.COM ') === 'anna.petrova@example.com', 'email lower-cased and trimmed');
ok(core.normalizeEmail('not-an-email') === '' && core.normalizeEmail('a@b') === '', 'bad email dropped');
ok(core.normalizePhone('+1 (415) 555-0100') === '+14155550100', 'phone with plus');
ok(core.normalizePhone('0014155550100') === '+14155550100', 'phone with 00 prefix');
ok(core.normalizePhone('442079460123') === '' && core.normalizePhone('+442079460123') === '+442079460123', 'foreign number without a plus is not turned into a US one');
ok(core.normalizePhone('+1 415 555 0100 ext 5') === '+14155550100' && core.normalizePhone('+1 415 555') === '', 'extension cut off, incomplete US number dropped');
ok(['a@example..com', '.a@example.com', 'a@-example.com', 'a@example'].every((e) => core.normalizeEmail(e) === ''), 'emails HubSpot would refuse are dropped');
ok(core.normalizePhone('+44 (0)20 7946 0123') === '+442079460123' && core.normalizePhone('0000000000') === '' && core.normalizePhone('+0123456789') === '', 'the (0) in a foreign number is dropped, a number cannot start with zero');
{
  const started = Date.now();
  core.cleanAndCheck('website', { headers: {}, body: { name: 'A', phone: '1' + ' '.repeat(300000) + '1' } }, { nowMs: NOW, state: {} }, cfg);
  ok(Date.now() - started < 500, 'a 300,000 character phone does not hang the run');
}
ok(core.cleanName('A'.repeat(79) + '\u{1F600}') === 'A'.repeat(79) && core.cleanText('A\ud83d') === 'A' && core.cleanName('Ann \u{1F600}') === 'Ann \u{1F600}', 'an emoji is never cut in half');
ok(core.normalizeEmail({ toString: 1 }) === '' && core.normalizePhone(['1']) === '' && core.cleanText({}) === '', 'objects and arrays become empty text');
ok(core.normalizePhone('4155550100') === '+14155550100', 'phone without country code gets the default region');
ok(core.normalizePhone('1 415 555 0100') === '+14155550100', 'country code written without plus is not doubled');
ok(core.normalizePhone('(212) 555-0147') === '+12125550147', 'US format with brackets');
ok(core.normalizePhone('12') === '' && core.normalizePhone('555-0100') === '', 'too short phone dropped');
ok(core.normalizeTelegramId(' 123456789 ') === '123456789', 'telegram id trimmed');
ok(core.normalizeTelegramId('@anna') === '', 'username is not an id');
ok(core.cleanName('  Anna   <b>Petrova</b> ') === 'Anna bPetrova/b', 'angle brackets removed from names');
ok(core.splitName('Anna Maria Petrova').lastname === 'Maria Petrova', 'first word is the first name, the rest the last name');

const web = core.normalizeLead({ name: ' Anna   Petrova ', email: 'ANNA@example.com', phone: '+1 415 555 0100' }, 'website');
ok(web.name === 'Anna Petrova' && web.email === 'anna@example.com' && web.firstname === 'Anna' && web.nameSource === 'given', 'normalizeLead cleans fields');
ok(throwsErr(() => core.normalizeLead({}, 'fax')), 'unknown channel rejected');

// ---------- Telegram ----------
let p = core.parseTelegramText('Anna Petrova +1 415 555 0100');
ok(p.name === 'Anna Petrova' && p.phone === '+14155550100' && p.message === '', 'Telegram text: name and phone');
p = core.parseTelegramText('Is the Park Avenue flat still available?');
ok(!p.phone && !p.email && !p.name && p.message === 'Is the Park Avenue flat still available?', 'Telegram text: a question stays a message');
p = core.parseTelegramText('Mark mark.lee@example.com');
ok(p.email === 'mark.lee@example.com' && p.name === 'Mark', 'Telegram text: name and email');
p = core.parseTelegramText('We can pay 1 200 000 for a house');
ok(!p.phone && p.message.startsWith('We can pay'), 'Telegram text: a price is not a phone number');
p = core.parseTelegramText('Call me at +1 212 555 0147 please');
ok(p.phone === '+12125550147' && !p.name && p.message === 'Call me at +1 212 555 0147 please', 'Telegram text: phone inside a sentence, no fake name');
p = core.parseTelegramText('Sarah Miller +1 628 555 0173 Can I view the apartment on Saturday?');
ok(p.name === 'Sarah Miller' && p.phone === '+16285550173' && p.message.includes('on Saturday?'), 'Telegram text: name, phone and question in one message');
ok(core.parseTelegramText('Call Me at +1 212 555 0147 please').name === '' && core.parseTelegramText('Hello +1 212 555 0147 are you open?').name === '', 'Telegram text: other words before the phone are not a name');
p = core.parseTelegramText('+1 415 555 0100 2-bedroom please');
ok(p.phone === '+14155550100' && p.message.includes('2-bedroom'), 'Telegram text: digits after the phone do not spoil it');

const tgUpdate = (message) => ({ update_id: 1, message: { message_id: 1, date: 1, chat: { id: 777000111, type: 'private' }, from: { id: 777000111, is_bot: false, first_name: 'Tester' }, ...message } });
ok(core.fromTelegram(tgUpdate({ text: '/start' })).kind === 'start', 'Telegram: /start');
ok(core.fromTelegram({ message: { chat: { id: -1, type: 'group' }, from: { id: 1 }, text: 'hi' } }).kind === 'ignore', 'Telegram: group chats ignored');
ok(core.fromTelegram(tgUpdate({ from: { id: 5, is_bot: true }, text: 'hi' })).kind === 'ignore', 'Telegram: bots ignored');
ok(core.fromTelegram(tgUpdate({ sticker: {} })).kind === 'ignore', 'Telegram: stickers ignored');
let t = core.fromTelegram(tgUpdate({ contact: { user_id: 777000111, phone_number: '14155550100', first_name: 'Anna' } }));
ok(t.kind === 'lead' && t.raw.phone === '+14155550100' && t.raw.telegramId === '777000111', 'Telegram: own shared contact, phone without plus');
t = core.fromTelegram(tgUpdate({ contact: { user_id: 999, phone_number: '+12125550147', first_name: 'Other' } }));
ok(t.raw.phone === '' && t.raw.name === '', "Telegram: someone else's contact card is not used as the phone");
t = core.fromTelegram(tgUpdate({ contact: { phone_number: '+12125550147', first_name: 'Book' } }));
ok(t.raw.phone === '', 'Telegram: address-book contact without user_id is not used as the phone');

// ---------- GoHighLevel ----------
const ghlContact = (extra) => ({ contact: { id: 'ghl_1', locationId: 'loc_1', firstName: 'Mark', lastName: 'Lee', contactName: 'mark lee', email: 'mark.lee@example.com', phone: '+12125550147', tags: ['hubspot_sync'], ...extra } });
let g = core.fromGhlContact(ghlContact(), cfg);
ok(g.ok && g.raw.name === 'Mark Lee' && g.raw.ghlContactId === 'ghl_1', 'GHL: tagged contact of our sub-account accepted, name from first and last name');
ok(!core.fromGhlContact(ghlContact({ locationId: 'other' }), cfg).ok, 'GHL: contact of another sub-account rejected');
ok(!core.fromGhlContact(ghlContact({ tags: ['f07_test'] }), cfg).ok, 'GHL: contact without the sync tag rejected');
ok(core.fromGhlContact(ghlContact({ tags: ['HubSpot_Sync'] }), cfg).ok, 'GHL: tag check ignores case');
ok(!core.fromGhlContact({}, cfg).ok, 'GHL: empty response rejected');

// ---------- search and plan ----------
const full = core.normalizeLead({ name: 'Anna Petrova', email: 'anna.petrova@example.com', phone: '+14155550100', telegramId: '777000111' }, 'telegram');
const sb = core.contactSearchBody(full, cfg);
ok(sb.filterGroups.length === 3 && sb.filterGroups[2].filters[0].propertyName === 'telegram_id' && sb.properties.includes('lead_chanel'), 'search: one OR group per key, reads lead_chanel');
ok(core.contactSearchBody(core.normalizeLead({ telegramId: '123456' }, 'telegram'), cfg).filterGroups.length === 1, 'search: Telegram ID only');
ok(core.contactSearchBody(core.normalizeLead({ name: 'X' }, 'website'), cfg) === null, 'search: nothing to search without keys');

const hsContact = (id, props) => ({ id, properties: props });
let m = core.matchContacts(full, [hsContact('c1', { email: 'Anna.Petrova@example.com', phone: '+1 (415) 555-0100' })], cfg);
ok(m.byEmail.length === 1 && m.byPhone.length === 1 && m.byTelegram.length === 0, 'match: stored email and phone compared after normalization');

ok(core.planActions(core.normalizeLead({ name: 'X' }, 'telegram'), {}).action === 'reject', 'plan: no keys, rejected');
ok(core.planActions(web, { byEmail: [], byPhone: [], byTelegram: [] }).action === 'create', 'plan: new lead, create');
ok(core.planActions(core.normalizeLead({ telegramId: '123456', message: 'hi' }, 'telegram'), {}).action === 'ask_phone', 'plan: unknown Telegram user without phone, ask for it');
const tgLead = core.normalizeLead({ name: 'Anna', phone: '+14155550100', telegramId: '777000111', trusted: true }, 'telegram');
const typedLead = core.normalizeLead({ name: 'Anna', phone: '+14155550100', telegramId: '777000111' }, 'telegram');
const plan = core.planActions(tgLead, { byPhone: [{ id: 'c1', leadChannel: 'Website', telegramId: '' }] });
ok(plan.action === 'known' && plan.contactId === 'c1', 'plan: same person by phone, known');
ok(core.planActions(tgLead, { byEmail: [{ id: 'c1' }], byPhone: [{ id: 'c2' }] }).action === 'review', 'plan: keys point to different contacts, review');
ok(core.planActions(tgLead, { byPhone: [{ id: 'c1' }, { id: 'c2' }] }).action === 'review', 'plan: two contacts share the phone, review');
ok(core.planActions(tgLead, { byPhone: [{ id: 'c1', telegramId: '555555' }] }).action === 'review', 'plan: contact already has another Telegram ID, review');
ok(core.planActions(tgLead, { byPhone: [{ id: 'c1', telegramId: '777000111' }], byTelegram: [{ id: 'c1', telegramId: '777000111' }] }).action === 'known', 'plan: same contact found by two keys, known');

ok(core.pickOwner(['o1', 'o2'], 'o9') === 'o9', 'owner: existing owner kept');
ok(core.pickOwner(['o1'], '') === 'o1', 'owner: single owner');
ok(core.pickOwner(['YOUR_OWNER_ID'], '') === '', 'owner: placeholder ignored');
const turns = {};
const picks = [1, 2, 3, 4, 5].map((n) => core.pickOwner(['o1', 'o2'], n === 3 ? 'o1' : '', turns));
ok(picks.join() === 'o1,o2,o1,o1,o2', 'owner: new leads in turn, a known owner does not use up a turn');

// ---------- request bodies ----------
let req = core.contactCreateRequest(web, 'o1', cfg);
ok(req.path.endsWith('/batch/upsert') && req.body.inputs[0].idProperty === 'email' && Object.keys(req.body.inputs[0].properties).join() === 'email', 'create: upsert sends the email only');
ok(core.newContactProperties(web, 'o1', cfg).lead_chanel === 'Website' && core.newContactProperties(web, 'o1', cfg).phone === '+14155550100', 'create: the rest is filled in for a new contact');
req = core.contactCreateRequest(tgLead, 'o1', cfg);
ok(req.path === '/crm/v3/objects/contacts' && req.body.properties.telegram_id === '777000111' && req.body.properties.lead_chanel === 'Telegram', 'create: shared phone, plain create with Telegram ID');
ok(!('telegram_id' in core.newContactProperties(typedLead, 'o1', cfg)), 'create: typed phone, the chat is not linked');

let up = core.contactUpdateProperties(tgLead, { firstname: 'Anna', lastname: 'Petrova', email: 'a@example.com', phone: '+14155550100', telegramId: '', ownerId: 'o1', leadChannel: 'Website' }, 'o1', cfg);
ok(up.telegram_id === '777000111' && up.lead_chanel === 'Website' && !up.firstname && !up.phone && !up.hubspot_owner_id, 'update: fills Telegram ID only, keeps names and the first channel');
ok(!('telegram_id' in core.contactUpdateProperties(typedLead, { phone: '+14155550100', leadChannel: 'Website' }, '', cfg)), 'update: typed phone, the chat is not linked');
up = core.contactUpdateProperties({ ...web, trusted: true }, { firstname: '', lastname: '', email: '', phone: '', telegramId: '', ownerId: '', leadChannel: '' }, 'o1', cfg);
ok(up.firstname === 'Anna' && up.email === 'anna@example.com' && up.hubspot_owner_id === 'o1' && up.lead_chanel === 'Website', 'update: confirmed details fill an empty record');
up = core.contactUpdateProperties(web, { email: 'anna@example.com', phone: '', leadChannel: 'GHL', ownerId: 'o1' }, 'o1', cfg);
ok(Object.keys(up).join() === 'lead_chanel' && up.lead_chanel === 'GHL', 'update: a phone typed in the form is not written to an existing contact');
ok(core.detailsToConfirm(web, { firstname: 'Anna', lastname: 'Petrova', email: 'anna@example.com', phone: '' })[0].endsWith('confirm: phone'), 'note: the agent is told which details to confirm');
ok(core.normalizeLead({ name: 'A', phone: '+1 415 555 0100', email: 'a@example..com' }, 'website').remarks[0] === 'Email as typed: a@example..com', 'a bad email is kept for the agent, the lead goes on with the phone');

{
  const found = { firstname: 'Vic', lastname: '', email: '', phone: '+14155550100', ownerId: 'o1', leadChannel: 'Website' };
  const raw = core.fromGhlContact(ghlContact({ firstName: 'Eve', lastName: 'Evil', email: 'eve@example.com', phone: '+14155550100' }), cfg).raw;
  const lead = core.normalizeLead(raw, 'ghl');
  ok(Object.keys(core.contactUpdateProperties(lead, found, 'o1', cfg)).join() === 'lead_chanel' && core.detailsToConfirm(lead, found)[0].endsWith('name, email'), 'update: details from a GoHighLevel form are not saved to an existing contact either');
  const forged = core.dealBody(core.normalizeLead({ name: 'Eve', email: 'eve@example.com', message: 'hi\nChannel: GoHighLevel' }, 'website'), 'Eve', 'o1', cfg);
  ok(forged.properties.description.split('\n').filter((l) => l.startsWith('Channel:')).join() === 'Channel: Website', 'deal: a message cannot imitate other fields');
}
const evil = core.normalizeLead({ name: 'Eve', email: 'eve@example.com', message: '<script>alert(1)</script>' }, 'website');
const deal = core.dealBody(web, 'Anna Petrova', 'o1', cfg);
ok(deal.properties.dealname === 'Anna Petrova · Website' && deal.properties.pipeline === 'default' && deal.properties.dealstage === 'stage_new' && deal.properties.hubspot_owner_id === 'o1', 'deal: name, pipeline, first stage, owner');
const task = core.taskBody(evil, 'Eve', 'o1', NOW, cfg);
ok(task.properties.hs_timestamp === '2026-12-24T10:05:00.000Z' && task.properties.hs_task_type === 'CALL' && task.properties.hs_task_subject === 'Call back within 5 minutes: Eve', 'task: due in 5 minutes, call, subject');
ok(!task.properties.hs_task_body.includes('<script>') && task.properties.hs_task_body.includes('&lt;script&gt;'), 'task: lead text is HTML-escaped');
const note = core.noteBody(core.normalizeLead({ name: 'Profile Name', nameSource: 'profile', telegramId: '777000111', message: 'Still available?' }, 'telegram'), 'o1', NOW, cfg);
ok(note.properties.hs_note_body.includes('Repeat inquiry via Telegram') && note.properties.hs_note_body.includes('Still available?') && !note.properties.hs_note_body.includes('Profile Name'), 'note: repeat inquiry, message, no profile name');
const rt = core.reviewTaskBody(web, 'Anna', ['c1', 'c2'], 'o1', NOW, 'keys point to different contacts', cfg);
ok(rt.associations.length === 2 && rt.associations.every((a) => a.types[0].associationTypeId === 204), 'review task: linked to both contacts');
const od = core.openDealSearchBody('c1', cfg);
ok(od.filterGroups[0].filters.some((f) => f.propertyName === 'associations.contact' && f.value === 'c1') && od.filterGroups[0].filters.some((f) => f.operator === 'NOT_IN'), 'open deal search: by contact, pipeline, not closed');
ok(core.replyText({ firstname: '<Anna>' }, cfg).includes('5 minutes') && core.replyText({ firstname: '<Anna>' }, cfg).includes('&lt;Anna&gt;'), 'Telegram reply escapes the name');

// ---------- rate limit ----------
const state = {};
const r = [1, 2, 3, 4, 5, 6].map((i) => core.throttle(state, 'web:1.2.3.4', NOW + i, 5, 600000).allowed);
ok(r.slice(0, 5).every(Boolean) && r[5] === false, 'rate limit: 6th request in 10 minutes dropped');
ok(core.throttle(state, 'web:1.2.3.4', NOW + 600010, 5, 600000).allowed, 'rate limit: allowed again after the window');
core.throttle(state, 'web:9.9.9.9', NOW, 5, 600000);
core.throttle(state, 'web:8.8.8.8', NOW + 700000, 5, 600000);
ok(!state['web:9.9.9.9'], 'rate limit: old senders pruned');

// ---------- n8n node "Clean and check lead" ----------
let c = core.cleanAndCheck('website', { headers: { 'x-forwarded-for': '1.1.1.1, 10.0.0.1' }, body: { name: 'Bot', email: 'bot@example.com', hr_ref2: 'Acme' } }, { nowMs: NOW, state: {} }, cfg);
ok(c.kind === 'drop' && c.reason.startsWith('honeypot') && c.answer.code === 200, 'clean: honeypot drops the request, the bot sees nothing special');
c = core.cleanAndCheck('website', { headers: {}, body: { name: 'No keys' } }, { nowMs: NOW, state: {} }, cfg);
ok(c.kind === 'drop' && c.answer.code === 422 && c.answer.body.message.includes('phone'), 'clean: website lead without phone or email refused, the visitor is told why');
c = core.cleanAndCheck('website', { headers: {}, body: { name: { a: 1 }, email: { toString: 1 }, phone: [1] } }, { nowMs: NOW, state: {} }, cfg);
ok(c.kind === 'drop' && c.answer.code === 422, 'clean: a crafted request does not crash the run');
{
  const s = {};
  const send = (xff) => core.cleanAndCheck('website', { headers: { 'x-forwarded-for': xff }, body: { name: 'A', phone: '+14155550100' } }, { nowMs: NOW, state: s }, cfg);
  const kinds = [1, 2, 3, 4, 5, 6].map((i) => send(`10.0.0.${i}, 203.0.113.9`));
  ok(kinds[4].kind === 'lead' && kinds[5].kind === 'drop' && kinds[5].answer.code === 429, 'clean: forged X-Forwarded-For does not bypass the limit, the visitor is told to wait');
  const tg = {};
  let last;
  for (let i = 0; i < 11; i += 1) last = core.cleanAndCheck('telegram', tgUpdate({ text: 'Hi' }), { nowMs: NOW, state: tg }, cfg);
  ok(last.kind === 'start' && last.replyText.includes('wait 10 minutes'), 'clean: 11th Telegram message in 10 minutes gets a request to wait');
  const more = ['Hi', '/start'].map((text) => core.cleanAndCheck('telegram', tgUpdate({ text }), { nowMs: NOW, state: tg }, cfg).kind);
  ok(more.join() === 'drop,drop', 'clean: after that the bot stays silent, also for /start');
  const v6 = {};
  const kinds6 = [1, 2, 3, 4, 5, 6].map((i) => core.cleanAndCheck('website', { headers: { 'x-forwarded-for': `2001:db8:0:1::${i}` }, body: { phone: '+14155550100' } }, { nowMs: NOW, state: v6 }, cfg).kind);
  ok(kinds6[5] === 'drop' && Object.keys(v6).join() === 'web:2001:db8:0:1::/64', 'clean: addresses of one IPv6 network count as one sender');
}
c = core.cleanAndCheck('telegram', tgUpdate({ text: '/start' }), {}, cfg);
ok(c.kind === 'start' && c.chatId === '777000111' && c.replyText.includes('Share my phone'), 'clean: /start asks for name and phone');
c = core.cleanAndCheck('telegram', tgUpdate({ text: 'Is it still available?' }), {}, cfg);
ok(c.kind === 'lead' && c.lead.nameSource === 'profile' && c.lead.telegramId === '777000111', 'clean: Telegram text without a name uses the profile name, marked as such');
c = core.cleanAndCheck('ghl', { statusCode: 404, body: {} }, { nowMs: NOW, state: {} }, cfg);
ok(c.kind === 'drop', 'clean: unknown GoHighLevel contact id dropped quietly');
ok(throwsErr(() => core.cleanAndCheck('ghl', { statusCode: 503, body: {} }, { nowMs: NOW, state: {} }, cfg)), 'clean: GoHighLevel outage stops the run (error alert)');

const twoOwners = { ...cfg, hubspot: { ...cfg.hubspot, owners: ['o1', 'o2'] } };
const seat = {};
const owned = ['a@example.com', 'b@example.com', 'c@example.com'].map((email) => core.decide(core.normalizeLead({ name: 'New Lead', email }, 'website'), [], '', NOW, twoOwners, seat));
ok(owned.map((d) => d.ownerId).join() === 'o1,o2,o1' && owned.every((d) => d.newContactProperties.hubspot_owner_id === d.ownerId && d.deal.properties.hubspot_owner_id === d.ownerId && d.task.properties.hubspot_owner_id === d.ownerId),
  'decide: contact, deal and task go to one owner, the next lead to the other');

// ---------- end to end: the live test plan against a fake HubSpot ----------
// Same order of calls as the n8n workflow (Find contact -> Decide -> Route -> HubSpot nodes).
function runWorkflow(hs, channel, input, ctx) {
  const cl = core.cleanAndCheck(channel, input, ctx, cfg);
  if (cl.kind !== 'lead') return cl;
  const found = hs.post('/crm/v3/objects/contacts/search', cl.searchBody);
  const pl = core.decide(cl.lead, found.results, cl.chatId, ctx.nowMs, cfg);
  const createDealAndTask = (contactId) => {
    const d = hs.post('/crm/v3/objects/deals', { ...pl.deal, associations: [core.assoc(contactId, 3)] });
    hs.post('/crm/v3/objects/tasks', { ...pl.task, associations: [core.assoc(contactId, 204), core.assoc(d.id, 216)] });
  };
  if (pl.action === 'create') {
    const res = hs.post(pl.createRequest.path, pl.createRequest.body);
    const id = res.id || res.results[0].id;
    const existed = res.results && res.results[0].new === false;
    hs.patch('/crm/v3/objects/contacts/' + id, { properties: existed ? { email: cl.lead.email } : pl.newContactProperties });
    createDealAndTask(id);
  } else if (pl.action === 'known') {
    hs.patch('/crm/v3/objects/contacts/' + pl.contactId, { properties: pl.updateProperties });
    const open = hs.post('/crm/v3/objects/deals/search', pl.openDealSearch);
    if (open.total > 0) hs.post('/crm/v3/objects/notes', { ...pl.note, associations: [core.assoc(pl.contactId, 202), core.assoc(open.results[0].id, 214)] });
    else createDealAndTask(pl.contactId);
  } else if (pl.action === 'review') {
    hs.post('/crm/v3/objects/tasks', pl.reviewTask);
  }
  return pl;
}

const hs = new FakeHubSpot(cfg);
const st = {};
const ctx = (min) => ({ nowMs: NOW + min * 60000, state: st });
const site = (body) => ({ headers: { 'x-forwarded-for': '203.0.113.7' }, body });

// 1. Website: Anna, new.
let out = runWorkflow(hs, 'website', site({ name: 'Anna Petrova', email: 'anna.petrova@example.com', phone: '+1 415 555 0100', message: '2-bedroom apartment, close to the park' }), ctx(0));
ok(out.action === 'create' && hs.store.contacts.length === 1 && hs.store.deals.length === 1 && hs.store.tasks.length === 1, 'E2E 1 website: contact, deal and call-back task created');
const anna = hs.store.contacts[0];
ok(anna.properties.lead_chanel === 'Website' && anna.properties.hubspot_owner_id === 'owner_1' && hs.store.tasks[0].properties.hs_task_subject.includes('Anna Petrova'), 'E2E 1 website: Lead channel Website, owner, task for Anna');
// 2. Telegram: Anna types her name and the same phone.
out = runWorkflow(hs, 'telegram', tgUpdate({ text: 'Anna Petrova +1 415 555 0100' }), ctx(2));
ok(out.action === 'known' && hs.store.contacts.length === 1 && hs.store.deals.length === 1 && hs.store.notes.length === 1, 'E2E 2 Telegram: same person by phone, no new contact or deal, a note');
ok(!anna.properties.telegram_id && anna.properties.lead_chanel === 'Website', 'E2E 2 Telegram: typed phone does not link the chat, first source kept');
ok(hs.store.notes[0].properties.hs_note_body.includes('not linked'), 'E2E 2 Telegram: the note tells the agent the phone was typed');
// 3. Telegram: a question with the same phone in one message.
out = runWorkflow(hs, 'telegram', tgUpdate({ text: '+1 415 555 0100 Is the Park Avenue flat still available?' }), ctx(4));
ok(out.action === 'known' && out.contactId === anna.id && hs.store.notes.length === 2 && hs.store.deals.length === 1, 'E2E 3 Telegram: question with the phone, note only');
ok(!hs.store.notes[1].properties.hs_note_body.includes('Tester'), 'E2E 3 Telegram: profile name not written to the note');
// 4. GoHighLevel: Mark, new.
out = runWorkflow(hs, 'ghl', { statusCode: 200, body: ghlContact() }, ctx(6));
const mark = hs.store.contacts[1];
ok(out.action === 'create' && hs.store.contacts.length === 2 && mark.properties.lead_chanel === 'GHL' && hs.store.deals[1].properties.dealname === 'Mark Lee · GoHighLevel', 'E2E 4 GHL: new contact with Lead channel GHL, deal and task');
// 5. Website: Mark again, email in capitals, phone in another format.
out = runWorkflow(hs, 'website', site({ name: 'Mark Lee', email: 'MARK.LEE@EXAMPLE.COM', phone: '(212) 555-0147', message: 'Can I see it on Saturday?' }), ctx(8));
ok(out.action === 'known' && out.contactId === mark.id && hs.store.contacts.length === 2 && hs.store.notes.length === 3, 'E2E 5 website: same email in capitals, no duplicate, note');
// 6. Website spam with the honeypot filled.
out = runWorkflow(hs, 'website', site({ name: 'Spam', email: 'spam@example.com', hr_ref2: 'x' }), ctx(9));
ok(out.kind === 'drop' && hs.store.contacts.length === 2, 'E2E 6 honeypot: nothing written');
// Totals after the plan: 6 leads in, 2 contacts, 2 deals, 2 tasks, 3 notes.
ok(hs.store.contacts.length === 2 && hs.store.deals.length === 2 && hs.store.tasks.length === 2 && hs.store.notes.length === 3, 'E2E totals: 2 contacts, 2 deals, 2 tasks, 3 notes, 0 duplicates');

// Closed deal: a later inquiry opens a new deal instead of a note.
hs.store.deals[0].properties.dealstage = 'closedlost';
runWorkflow(hs, 'ghl', { statusCode: 200, body: ghlContact({ id: 'ghl_2', firstName: 'Anna', lastName: 'Petrova', email: 'anna.petrova@example.com', phone: '+14155550100' }) }, ctx(29));
ok(hs.store.contacts.length === 2 && hs.store.deals.length === 3 && hs.store.tasks.length === 3, 'E2E closed deal: repeat inquiry opens a new deal and task');
// "Share my phone": Telegram confirms the number, so the chat is linked and later messages need no phone.
runWorkflow(hs, 'telegram', tgUpdate({ contact: { user_id: 777000111, phone_number: '14155550100', first_name: 'Anna' } }), ctx(29));
ok(anna.properties.telegram_id === '777000111', 'E2E Telegram: shared phone links the chat to the contact');
out = runWorkflow(hs, 'telegram', tgUpdate({ text: 'Back again, any 3-bedroom options?' }), ctx(30));
ok(out.action === 'known' && hs.store.deals.length === 3 && hs.store.notes.length === 5, 'E2E Telegram: linked chat recognized without a phone, note only');
// Conflict: email of one contact, phone of another, goes to review.
out = runWorkflow(hs, 'website', site({ name: 'Mixed', email: 'anna.petrova@example.com', phone: '(212) 555-0147' }), ctx(31));
ok(out.action === 'review' && hs.store.contacts.length === 2 && hs.store.tasks.length === 4, 'E2E conflict: review task, nothing merged');
// Unknown Telegram user without a phone: the bot asks, nothing is written.
out = runWorkflow(hs, 'telegram', { message: { chat: { id: 42424242, type: 'private' }, from: { id: 42424242, first_name: 'New' }, text: 'Hello?' } }, ctx(32));
ok(out.action === 'ask_phone' && hs.store.contacts.length === 2, 'E2E unknown Telegram user: asked for a phone, nothing written');
// Website lead without email, then the same phone again: matched by phone.
runWorkflow(hs, 'website', site({ name: 'Sofia Mendes', phone: '+1 305 555 0123' }), ctx(33));
out = runWorkflow(hs, 'website', site({ name: 'Sofia Mendes', phone: '305-555-0123', message: 'Second try' }), ctx(34));
ok(out.action === 'known' && hs.store.contacts.length === 3, 'E2E phone only: second request matched by phone');
// A stranger types phones in Telegram: the bot answers the same for a client and for an unknown number,
// and the client's contact is not changed.
{
  const stranger = (text) => runWorkflow(hs, 'telegram', { message: { chat: { id: 555000555, type: 'private' }, from: { id: 555000555, first_name: 'Guest' }, text } }, ctx(35));
  const before = JSON.stringify(hs.store.contacts);
  const client = stranger('+1 305 555 0123');
  ok(client.action === 'known' && JSON.stringify(hs.store.contacts) === before, "E2E typed phone of a client: the client's contact is not changed");
  const linked = stranger('+1 415 555 0100');
  const unknown = stranger('+1 646 555 0188');
  ok(linked.action === 'review' && unknown.action === 'create', 'E2E typed phones: known, linked to another chat and new ones take different routes');
  ok(client.replyText === linked.replyText && client.replyText === unknown.replyText && !client.replyText.includes('Sofia'), 'E2E typed phones: the reply is the same, nothing about the CRM is revealed');
  ok(stranger('Hello?').action === 'ask_phone', 'E2E typed phones: the next message is not recognized either');
}
// The form: someone else's email with their own phone, and a search index that lags behind.
{
  const crm = new FakeHubSpot(cfg);
  const send = (body, min) => runWorkflow(crm, 'website', site(body), { nowMs: NOW + min * 60000, state: {} });
  send({ name: 'Anna Petrova', email: 'anna@example.com' }, 0);
  send({ name: 'Mallory', email: 'anna@example.com', phone: '+1 212 555 0199' }, 1);
  ok(!crm.store.contacts[0].properties.phone && crm.store.notes[0].properties.hs_note_body.includes('confirm: name, phone'), 'E2E form: a stranger cannot add a phone to an existing contact, the agent is warned');
  crm.searchLag = true;
  send({ name: 'Mallory X', email: 'anna@example.com', phone: '+1 212 555 0199' }, 2);
  ok(crm.store.contacts.length === 1 && crm.store.contacts[0].properties.firstname === 'Anna' && !crm.store.contacts[0].properties.phone, 'E2E search lag: a fresh contact is neither duplicated nor overwritten');
}
// Rate limit across the run: the same IP sent 6 requests in the first 10 minutes? (1, 5, 6 at 0, 8, 9 min) -> all allowed.
ok(hs.store.contacts.every((x) => x.properties.hubspot_owner_id === 'owner_1'), 'E2E every contact has an owner');
// HubSpot failure: the run throws, so n8n retries and then the error workflow sends the alert.
const broken = new FakeHubSpot({ ...cfg, hubspot: { ...cfg.hubspot } });
broken.post = () => { throw new Error('503 HubSpot unavailable'); };
ok(throwsErr(() => runWorkflow(broken, 'website', site({ name: 'Zoe', email: 'zoe@example.com' }), { nowMs: NOW, state: {} })), 'E2E HubSpot failure: run stops with an error (alert path)');

// ---------- the exported n8n workflow itself ----------
// The same scenarios, now through the exported JSON: its connections, Code nodes and expressions.
const mainWorkflow = require('../workflows/realty-lead-sync.json');
const alertWorkflow = require('../workflows/error-alert.json');
const { buildCodeNode, NODES } = require('../scripts/build_code_nodes.js');
const nodeOf = (wf, name) => wf.nodes.find((n) => n.name === name);
for (const name of Object.keys(NODES)) {
  // The settings block is left out, so this also passes after you fill in src/config.js.
  const rules = (code) => code.slice(code.indexOf('// Generated from'));
  ok(rules(nodeOf(mainWorkflow, name).parameters.jsCode) === rules(buildCodeNode(name)), `export: code of "${name}" equals the tested source`);
}
const exported = JSON.stringify([mainWorkflow, alertWorkflow]);
ok(!/webhookId|@gmail|Bearer |pat-|\b\d{9,}\b/.test(exported.replace(/415 555 0100/g, '')), 'export: no credentials, webhook ids or account ids');
ok([mainWorkflow, alertWorkflow].every((w) => w.active === false), 'export: workflows are inactive');

const { WorkflowRunner } = require('./workflow_runner.js');
const testCode = (code) => code.replace('YOUR_PIPELINE_ID', 'default').replace('YOUR_STAGE_NEW_ID', 'stage_new')
  .replace('YOUR_OWNER_ID', 'owner_1').replace('YOUR_GHL_LOCATION_ID', 'loc_1');
const crm = new FakeHubSpot(cfg);
const GHL_ID = 'ghlcontact0000000001';
const wf = new WorkflowRunner(mainWorkflow, {
  hubspot: crm, configure: testCode, ghlContacts: { [GHL_ID]: { ...ghlContact().contact, id: GHL_ID } },
});
const totals = () => ['contacts', 'deals', 'tasks', 'notes'].map((k) => crm.store[k].length).join('/');
const ends = (path, name) => path[path.length - 1] === name;

let route = wf.run('Website form', site({ name: 'Anna Petrova', email: 'anna.petrova@example.com', phone: '+1 415 555 0100', message: '2-bedroom' }));
ok(ends(route, 'From Telegram?') && totals() === '1/1/1/0' && crm.store.contacts[0].properties.firstname === 'Anna', 'workflow 1 website: contact, deal, task');
ok(wf.answer.code === 200 && wf.answer.body.ok && route.indexOf('Answer the form') < route.indexOf('Find contact in HubSpot'), 'workflow 1 website: the visitor gets the answer before HubSpot is called');
ok(crm.store.tasks[0].associations.map((x) => x.to.id).join() === `${crm.store.contacts[0].id},${crm.store.deals[0].id}`, 'workflow 1 website: task linked to the contact and the deal');
route = wf.run('Telegram bot', tgUpdate({ text: '/start' }));
ok(ends(route, 'Ask for phone') && wf.messages[0].keyboard === 'replyKeyboard' && totals() === '1/1/1/0', 'workflow 2 Telegram /start: the bot asks for a phone, nothing written');
route = wf.run('Telegram bot', tgUpdate({ text: 'Anna Petrova +1 415 555 0100' }));
ok(route.includes('Add note to deal') && ends(route, 'Confirm in Telegram') && totals() === '1/1/1/1', 'workflow 3 Telegram: known by phone, note, reply');
ok(crm.store.notes[0].associations[1].to.id === crm.store.deals[0].id, 'workflow 3 Telegram: note linked to the open deal');
wf.run('Telegram bot', tgUpdate({ contact: { user_id: 777000111, phone_number: '14155550100', first_name: 'Anna' } }));
wf.run('Telegram bot', tgUpdate({ text: 'Is the Park Avenue flat still available?' }));
ok(totals() === '1/1/1/3' && crm.store.contacts[0].properties.telegram_id === '777000111', 'workflow 4 Telegram: shared phone links the chat, the question is a note');
wf.run('GoHighLevel', { body: { contact_id: GHL_ID } });
ok(totals() === '2/2/2/3' && crm.store.contacts[1].properties.lead_chanel === 'GHL', 'workflow 5 GoHighLevel: contact read back from the API, contact, deal, task');
ok(wf.answer.code === 200 && wf.answer.body.received === true, 'workflow 5 GoHighLevel: the webhook gets its own answer');
wf.run('Website form', site({ name: 'Mark Lee', email: 'MARK.LEE@EXAMPLE.COM', phone: '(212) 555-0147' }));
ok(totals() === '2/2/2/4', 'workflow 6 website: email in capitals, no duplicate, note');
ok(ends(wf.run('Website form', site({ email: 'bot@example.com', hr_ref2: 'x' })), 'Ignore: spam or no contact') && totals() === '2/2/2/4', 'workflow: honeypot goes to Ignore');
ok(wf.run('Website form', site({ name: 'No contact' })).length === 0, 'workflow: form without email and phone does not start a run');
ok([{ contact_id: '../users' }, { contact_id: { toString: 1 } }, { contact_id: [GHL_ID] }].every((body) => wf.run('GoHighLevel', { body }).length === 0), 'workflow: malformed GoHighLevel id does not start a run');
wf.run('Website form', { headers: {}, body: { name: 'A', phone: '555-0100' } });
ok(wf.answer.code === 422 && wf.answer.body.ok === false && totals() === '2/2/2/4', 'workflow: a short phone is refused, the form does not say "Thank you"');
ok(ends(wf.run('GoHighLevel', { body: { contact_id: 'forged00000000000000' } }), 'Ignore: spam or no contact'), 'workflow: forged GoHighLevel id is ignored');
wf.ghlStatuses = [503, 200];
route = wf.run('GoHighLevel', { body: { contact_id: GHL_ID } });
ok(route.includes('Wait 20 seconds') && route.includes('Find contact in HubSpot'), 'workflow: GoHighLevel busy, the contact is read again');
crm.store.notes.pop();
wf.ghlStatuses = [429, 503];
ok(throwsErr(() => wf.run('GoHighLevel', { body: { contact_id: GHL_ID } })), 'workflow: GoHighLevel still down, the run fails and the alert fires');
crm.store.deals[0].properties.dealstage = 'closedwon';
wf.run('Telegram bot', tgUpdate({ text: 'I want to see one more flat' }));
ok(totals() === '2/3/3/4', 'workflow: closed deal, a repeat inquiry opens a new deal and task');
route = wf.run('Website form', site({ name: 'Mixed', email: 'anna.petrova@example.com', phone: '(212) 555-0147' }));
ok(route.includes('Create review task') && totals() === '2/3/4/4', 'workflow: conflicting keys go to a review task');
route = wf.run('Telegram bot', tgUpdate({ from: { id: 42424242, first_name: 'New' }, chat: { id: 42424242, type: 'private' }, text: 'Hello?' }));
ok(ends(route, 'Ask for phone') && totals() === '2/3/4/4', 'workflow: unknown Telegram user is asked for a phone');

const failed = { execution: { url: 'https://n8n.example/1', lastNodeExecuted: 'Find contact in HubSpot', error: { message: '404 <not found>' } }, workflow: { name: 'Realty Lead Sync' } };
let alert = new WorkflowRunner(alertWorkflow, {});
alert.run('Lead sync failed', failed);
ok(alert.messages.length === 0, 'alert: nothing is sent while the chat is not set');
alert = new WorkflowRunner(alertWorkflow, { configure: (code) => code.replace("ALERT_CHAT_ID = ''", "ALERT_CHAT_ID = '1'") });
alert.run('Lead sync failed', failed);
alert.run('Lead sync failed', { execution: { error: { message: '409 anna@example.com +14155550100 exists' } } });
ok(alert.messages[1].text.includes('409 [email] [phone] exists'), 'alert: emails and phones are masked');
ok(alert.messages[0].text.includes('Find contact in HubSpot') && alert.messages[0].text.includes('&lt;not found&gt;'), 'alert: step and escaped error text');
for (let i = 0; i < 20; i += 1) alert.run('Lead sync failed', failed);
ok(alert.messages.length === 5 && alert.messages[4].text.includes('paused'), 'alert: at most 5 messages in 10 minutes, the last one says so');

// ---------- the website form ----------
for (const file of ['wordpress-block.html', 'viewing-request.html']) {
  const page = fs.readFileSync(path.join(__dirname, '../site', file), 'utf8');
  const script = page.slice(page.indexOf('<script>') + 8, page.indexOf('</script>'));
  ok(!script.includes('&'), `${file}: no ampersand in the script, WordPress would break it`);
  const rule = new Function(script.slice(script.indexOf('function phoneLooksRight'), script.indexOf('function say')) + 'return phoneLooksRight;')();
  const phones = ['+1 415 555 0100', '(415) 555-0100', '1 415 555 0100', '4155550100', '0014155550100', '+44 20 7946 0123', '00442079460123',
    '+44 (0)20 7946 0123', '(0)20 7946 0123', '+0000000000', '442079460123', '+1 415 555', '4155550100' + ' '.repeat(50) + '1', '555-0100', '+1 415 555 0100 ext 5', '+12', '+1234567890123456', 'call me'];
  const differ = phones.filter((v) => rule(v) !== Boolean(core.normalizePhone(v)));
  ok(!differ.length, `${file}: the form and n8n agree on ${phones.length} phone formats` + (differ.length ? ': ' + differ.join(' | ') : ''));
}

console.log(fail ? `\n${fail} of ${count} FAILED` : `\nall ${count} checks passed`);
process.exit(fail ? 1 : 0);
