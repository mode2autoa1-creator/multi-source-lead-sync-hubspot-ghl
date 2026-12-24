// Pure functions: turn a lead from any channel into one clean shape, decide what to do
// in HubSpot, and build the HubSpot request bodies. No network calls here, so everything
// is testable offline with tests/run_tests.js. The n8n Code nodes carry a copy of this file.
const config = require('./config.js');

// ---------- cleaning ----------

const EMAIL_RE = /^[a-z0-9!#$%&'*+/=?^_{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_{|}~-]+)*@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/i;

// Public input: only text and numbers count. Objects and arrays become empty text, so a crafted
// request cannot crash the run.
function asText(v) {
  return typeof v === 'string' || typeof v === 'number' ? String(v) : '';
}

// Cut to a length without leaving half of an emoji, which HubSpot could refuse.
function cut(s, max) {
  return s.slice(0, max).replace(/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g, '');
}

function cleanText(v, max = 1000) {
  return cut(asText(v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\r\n?/g, '\n')
    .trim(), max);
}

function cleanName(v) {
  return cut(cleanText(v, 200).replace(/[<>]/g, '').replace(/\s+/g, ' ').trim(), 80);
}

function splitName(full) {
  const parts = cleanName(full).split(' ').filter(Boolean);
  return { firstname: parts[0] || '', lastname: parts.slice(1).join(' ') };
}

function normalizeEmail(v) {
  const s = asText(v).trim().toLowerCase();
  return s.length <= 254 && EMAIL_RE.test(s) ? s : '';
}

// Phone in international format (E.164). A number without a country code is accepted only when it
// has the length of a number of the default region; otherwise the country is unknown and '' is returned.
// Tuned for North American numbers; a client deployment would use libphonenumber.
function normalizePhone(v, region = config.defaultRegionCode, nationalLength = config.nationalNumberLength) {
  let s = asText(v).trim();
  if (!s || s.length > 40) return ''; // no phone is this long, and the pattern below is slow on long input
  s = s.replace(/\s*(?:ext|x)\.?\s*\d{1,6}$/i, '');
  const plus = s.startsWith('+') || s.startsWith('00');
  if (plus) s = s.replace('(0)', ''); // "+44 (0)20 ...": the zero is dialled only inside the country
  s = s.replace(/^00/, '').replace(/\D/g, '');
  const rd = asText(region).replace(/\D/g, '');
  const full = Boolean(rd) && s.startsWith(rd) && s.length === rd.length + nationalLength;
  if (full) return '+' + s; // "+1 415 555 0100" or "1 415 555 0100"
  if (plus) return s.length >= 8 && s.length <= 15 && !s.startsWith('0') && !(rd && s.startsWith(rd)) ? '+' + s : '';
  return rd && s.length === nationalLength ? '+' + rd + s : '';
}

function normalizeTelegramId(v) {
  const s = asText(v).trim();
  return /^\d{3,20}$/.test(s) ? s : '';
}

function escapeHtml(v) {
  return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// ---------- channel adapters ----------

// Free text from Telegram: "Anna Petrova +1 415 555 0100" -> name and phone; anything else is a message.
function parseTelegramText(text) {
  const t = cleanText(text, 1000);
  const emailMatch = t.match(/[^\s@<>()",;:]+@[^\s@<>()",;:]+\.[a-z]{2,}/i);
  const email = emailMatch ? normalizeEmail(emailMatch[0]) : '';
  let rest = emailMatch ? t.replace(emailMatch[0], ' ') : t;
  const phoneMatch = rest.match(/(?:\+|00)?\d[\d\s().-]{6,}\d/);
  let digits = phoneMatch ? phoneMatch[0] : '';
  // "+1 415 555 0100 2-bedroom": drop the last group of digits until the rest is a phone number.
  while (digits && !normalizePhone(digits)) digits = digits.replace(/(?:^|[\s().-]+)\+?\d*$/, '');
  const phone = digits.replace(/\D/g, '').length >= 9 ? normalizePhone(digits) : '';
  if (phone) rest = rest.replace(digits, ' ');
  rest = rest.replace(/\s+/g, ' ').trim().replace(/^[\s,;:.\-–—]+|[\s,;:.\-–—]+$/g, '');
  const hasContact = Boolean(email || phone);
  // A name is the words before or after the contact, in one piece: "Anna Petrova +1 415 555 0100".
  // "Call me at +1 ... please" leaves words on both sides, so it stays a message.
  const looksLikeName = rest.length <= 60 && t.includes(rest)
    && /^\p{L}[\p{L}'’.-]*(?: \p{L}[\p{L}'’.-]*){0,3}$/u.test(rest);
  // "Sarah Miller +1 415 555 0100 Can I view it on Saturday?": two to four capitalized words before the contact.
  const contactAt = Math.min(...[phone && digits, emailMatch && emailMatch[0]].filter(Boolean).map((x) => t.indexOf(x)));
  const before = hasContact ? t.slice(0, contactAt).trim().replace(/[\s,;:.\-–—]+$/, '') : '';
  const nameBefore = before.length <= 60 && /^\p{Lu}[\p{L}'’.-]*(?: \p{Lu}[\p{L}'’.-]*){1,3}$/u.test(before) ? before : '';
  return {
    email,
    phone,
    name: hasContact && looksLikeName ? rest : nameBefore,
    message: hasContact && (looksLikeName || !rest) ? '' : t,
  };
}

// One Telegram update -> { kind: 'ignore' | 'start' | 'lead', ... }.
function fromTelegram(update) {
  const m = update && update.message;
  if (!m || !m.chat || m.chat.type !== 'private' || !m.from || m.from.is_bot) return { kind: 'ignore' };
  const telegramId = normalizeTelegramId(m.from.id);
  const base = {
    chatId: String(m.chat.id),
    telegramId,
    profileName: cleanName([m.from.first_name, m.from.last_name].filter(Boolean).join(' ')),
  };
  if (m.contact) {
    // "Share my phone" sends the user's own contact (with their user_id). A forwarded card or an
    // address-book contact of someone else is not used as the lead's phone.
    const own = Boolean(m.contact.user_id) && String(m.contact.user_id) === String(m.from.id);
    const p = String(m.contact.phone_number || '');
    return {
      kind: 'lead',
      ...base,
      raw: {
        name: own ? cleanName([m.contact.first_name, m.contact.last_name].filter(Boolean).join(' ')) : '',
        phone: own ? normalizePhone(p.startsWith('+') ? p : '+' + p) : '',
        email: '',
        message: own ? '' : 'Shared a contact card that is not their own.',
        telegramId,
        trusted: own, // Telegram confirms that the number belongs to this account
      },
    };
  }
  const text = typeof m.text === 'string' ? m.text : '';
  if (/^\/start\b/i.test(text.trim())) return { kind: 'start', ...base };
  if (!text.trim()) return { kind: 'ignore' }; // stickers, photos, voice notes: not handled here
  const p = parseTelegramText(text);
  return { kind: 'lead', ...base, raw: { name: p.name, phone: p.phone, email: p.email, message: p.message, telegramId } };
}

// GoHighLevel API contact (GET /contacts/{id}) -> raw lead. The webhook body is never trusted:
// the contact must exist, belong to our sub-account and carry the sync tag.
function fromGhlContact(response, cfg = config) {
  const c = (response && (response.contact || response)) || {};
  if (!c.id) return { ok: false, reason: 'contact not found' };
  if (cfg.ghl.locationId && c.locationId !== cfg.ghl.locationId) return { ok: false, reason: 'contact of another sub-account' };
  const tags = (Array.isArray(c.tags) ? c.tags : []).map((t) => String(t).toLowerCase());
  if (cfg.ghl.syncTag && !tags.includes(String(cfg.ghl.syncTag).toLowerCase())) return { ok: false, reason: 'sync tag missing' };
  const name = cleanName([c.firstName, c.lastName].filter(Boolean).join(' ') || c.contactName || c.name);
  return { ok: true, raw: { name, email: c.email || '', phone: c.phone || '', message: '', ghlContactId: String(c.id) } };
}

// `trusted` = Telegram confirmed that the phone belongs to the sender ("Share my phone").
// Everything else was typed by someone, also the contacts in GoHighLevel, which often come from public forms.
// Typed details are never saved to an existing contact.
function normalizeLead(raw, channel) {
  if (!config.channels.includes(channel)) throw new Error('unknown channel: ' + channel);
  const r = raw || {};
  const name = cleanName(r.name);
  const { firstname, lastname } = splitName(name);
  const email = normalizeEmail(r.email);
  const phone = normalizePhone(r.phone);
  const typed = [];
  if (!email && cleanName(r.email)) typed.push('Email as typed: ' + cleanName(r.email));
  if (!phone && cleanName(r.phone)) typed.push('Phone as typed: ' + cleanName(r.phone));
  return {
    channel,
    trusted: r.trusted === true,
    name,
    nameSource: name ? (r.nameSource === 'profile' ? 'profile' : 'given') : '',
    firstname,
    lastname,
    email,
    phone,
    telegramId: normalizeTelegramId(r.telegramId),
    remarks: typed, // extra lines for the agent
    message: cleanText(r.message, 1000),
    ghlContactId: cleanText(r.ghlContactId, 64),
  };
}

function hasKey(lead) {
  return Boolean(lead && (lead.email || lead.phone || lead.telegramId));
}

// Soft rate limit for the public webhooks: at most `limit` requests per sender in `windowMs`.
// `state` is n8n workflow static data; the function changes it in place.
function throttle(state, key, nowMs, limit = config.limits.perSenderPer10Min, windowMs = 600000) {
  const s = state && typeof state === 'object' ? state : {};
  const hits = (Array.isArray(s[key]) ? s[key] : []).filter((t) => nowMs - t < windowMs);
  const allowed = hits.length < limit;
  const firstRefusal = hits.length === limit; // so that the sender can be told once, not every time
  if (allowed || firstRefusal) hits.push(nowMs);
  s[key] = hits;
  for (const k of Object.keys(s)) {
    const h = s[k];
    if (!Array.isArray(h) || !h.length || nowMs - h[h.length - 1] >= windowMs) delete s[k];
  }
  return { allowed, firstRefusal, state: s };
}

// ---------- HubSpot: find and decide ----------

function contactProps(cfg = config) {
  return ['email', 'phone', 'firstname', 'lastname', cfg.hubspot.telegramIdProperty, cfg.hubspot.leadChannelProperty, 'hubspot_owner_id'];
}

// One search call: OR across the keys the lead has (email, phone, Telegram ID).
function contactSearchBody(lead, cfg = config) {
  const groups = [];
  if (lead.email) groups.push({ filters: [{ propertyName: 'email', operator: 'EQ', value: lead.email }] });
  if (lead.phone) groups.push({ filters: [{ propertyName: 'phone', operator: 'EQ', value: lead.phone }] });
  if (lead.telegramId) groups.push({ filters: [{ propertyName: cfg.hubspot.telegramIdProperty, operator: 'EQ', value: lead.telegramId }] });
  if (!groups.length) return null;
  return { filterGroups: groups, properties: contactProps(cfg), limit: 10 };
}

function toContact(c, cfg = config) {
  const p = (c && c.properties) || {};
  return {
    id: String(c.id),
    email: normalizeEmail(p.email),
    phone: normalizePhone(p.phone),
    firstname: p.firstname || '',
    lastname: p.lastname || '',
    telegramId: normalizeTelegramId(p[cfg.hubspot.telegramIdProperty]),
    leadChannel: p[cfg.hubspot.leadChannelProperty] || '',
    ownerId: p.hubspot_owner_id ? String(p.hubspot_owner_id) : '',
  };
}

// Which found contacts match which key of the lead (compared after the same normalization).
function matchContacts(lead, results, cfg = config) {
  const list = (Array.isArray(results) ? results : []).map((c) => toContact(c, cfg));
  return {
    byEmail: lead.email ? list.filter((c) => c.email === lead.email) : [],
    byPhone: lead.phone ? list.filter((c) => c.phone === lead.phone) : [],
    byTelegram: lead.telegramId ? list.filter((c) => c.telegramId === lead.telegramId) : [],
  };
}

const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);

// existing = { byEmail, byPhone, byTelegram }: contacts (or lists of contacts) found for each key.
function planActions(lead, existing, cfg = config) {
  if (!hasKey(lead)) return { action: 'reject', reason: 'no contact key (email, phone or Telegram ID)' };
  const m = existing || {};
  const all = [].concat(asList(m.byEmail), asList(m.byPhone), asList(m.byTelegram));
  const ids = Array.from(new Set(all.map((c) => String(c.id))));
  if (ids.length > 1) return { action: 'review', reason: 'keys point to different contacts', contactIds: ids };
  if (!ids.length) {
    if (lead.channel === 'telegram' && !lead.phone && !lead.email) {
      return { action: 'ask_phone', reason: 'new Telegram lead without a phone number' };
    }
    return { action: 'create' };
  }
  const found = all.find((c) => String(c.id) === ids[0]);
  if (lead.telegramId && found.telegramId && found.telegramId !== lead.telegramId) {
    return { action: 'review', reason: 'the contact already has another Telegram ID', contactIds: ids };
  }
  return { action: 'known', contactId: String(found.id) };
}

// Existing owner stays. New leads go to the owners in turn; `turns` is n8n workflow static data.
function pickOwner(owners, existingOwnerId, turns = {}) {
  if (existingOwnerId) return String(existingOwnerId);
  const list = (owners || []).map(String).filter((o) => o && !o.startsWith('YOUR_'));
  if (!list.length) return '';
  const turn = (Number(turns.next) || 0) % list.length;
  turns.next = (turn + 1) % list.length;
  return list[turn];
}

// ---------- HubSpot: request bodies ----------

const assoc = (id, typeId) => ({ to: { id: String(id) }, types: [{ associationCategory: 'HUBSPOT_DEFINED', associationTypeId: typeId }] });
const TASK_TO_CONTACT = 204; // HubSpot association type

// Everything known about a new person. The Telegram chat is linked only when the phone was shared, not typed.
function newContactProperties(lead, ownerId, cfg = config) {
  const properties = {};
  if (lead.firstname) properties.firstname = lead.firstname;
  if (lead.lastname) properties.lastname = lead.lastname;
  if (lead.email) properties.email = lead.email;
  if (lead.phone) properties.phone = lead.phone;
  if (lead.telegramId && lead.trusted) properties[cfg.hubspot.telegramIdProperty] = lead.telegramId;
  properties[cfg.hubspot.leadChannelProperty] = cfg.hubspot.leadChannelValues[lead.channel];
  if (ownerId) properties.hubspot_owner_id = ownerId;
  return properties;
}

function contactCreateRequest(lead, ownerId, cfg = config) {
  if (lead.email) {
    // Upsert by email is atomic: two parallel requests for one email never create two contacts.
    // Only the email is sent. HubSpot answers new: true or false, and the next step fills in the
    // rest for a new contact only, so a contact the search has not indexed yet is not overwritten.
    return { method: 'POST', path: '/crm/v3/objects/contacts/batch/upsert', body: { inputs: [{ idProperty: 'email', id: lead.email, properties: { email: lead.email } }] } };
  }
  return { method: 'POST', path: '/crm/v3/objects/contacts', body: { properties: newContactProperties(lead, ownerId, cfg) } };
}

// Known person. Confirmed details fill empty fields; typed ones go only into the note.
// Names, email, phone, owner and the first lead channel are never overwritten; an empty owner or channel is filled in.
function contactUpdateProperties(lead, found, ownerId, cfg = config) {
  const props = {};
  if (lead.trusted) {
    if (!found.firstname && lead.firstname) props.firstname = lead.firstname;
    if (!found.lastname && lead.lastname) props.lastname = lead.lastname;
    if (!found.email && lead.email) props.email = lead.email;
    if (!found.phone && lead.phone) props.phone = lead.phone;
    if (!found.telegramId && lead.telegramId) props[cfg.hubspot.telegramIdProperty] = lead.telegramId;
  }
  if (!found.ownerId && ownerId) props.hubspot_owner_id = ownerId;
  // Always present, so the update is never empty: the stored channel if there is one, else this channel.
  props[cfg.hubspot.leadChannelProperty] = found.leadChannel || cfg.hubspot.leadChannelValues[lead.channel];
  return props;
}

// What the agent should confirm on the call: typed details that differ from the contact.
function detailsToConfirm(lead, found) {
  if (lead.trusted) return [];
  const differ = [];
  const name = [found.firstname, found.lastname].filter(Boolean).join(' ');
  if (lead.nameSource === 'given' && lead.name.toLowerCase() !== name.toLowerCase()) differ.push('name');
  if (lead.phone && lead.phone !== found.phone) differ.push('phone');
  if (lead.email && lead.email !== found.email) differ.push('email');
  return differ.length ? [`Not saved to the contact, please confirm: ${differ.join(', ')}`] : [];
}

// A Telegram profile name is not shown as "Name:": it is a display name, not what the lead gave.
function leadDetails(lead, cfg = config) {
  const lines = [];
  if (lead.name && lead.nameSource !== 'profile') lines.push('Name: ' + lead.name);
  if (lead.phone) lines.push('Phone: ' + lead.phone);
  if (lead.email) lines.push('Email: ' + lead.email);
  if (lead.message) lines.push('Message: ' + lead.message.replace(/\n+/g, ' ')); // one line, so it cannot imitate other fields
  lines.push('Channel: ' + cfg.channelLabels[lead.channel]);
  return lines.concat(lead.remarks || []);
}

const htmlLines = (lines) => lines.map(escapeHtml).join('<br>');

function dealBody(lead, displayName, ownerId, cfg = config) {
  const properties = {
    dealname: `${displayName || 'New lead'} · ${cfg.channelLabels[lead.channel]}`,
    pipeline: cfg.hubspot.pipelineId,
    dealstage: cfg.hubspot.stages.new,
    description: cut(leadDetails(lead, cfg).join('\n'), 2000),
  };
  if (ownerId) properties.hubspot_owner_id = ownerId;
  return { properties };
}

function taskBody(lead, displayName, ownerId, nowMs, cfg = config) {
  const properties = {
    hs_timestamp: new Date(nowMs + cfg.callbackMinutes * 60000).toISOString(),
    hs_task_subject: `Call back within ${cfg.callbackMinutes} minutes: ${displayName || 'new lead'}`,
    hs_task_body: htmlLines(['New viewing request.'].concat(leadDetails(lead, cfg))),
    hs_task_status: 'NOT_STARTED',
    hs_task_priority: 'HIGH',
    hs_task_type: 'CALL',
  };
  if (ownerId) properties.hubspot_owner_id = ownerId;
  return { properties };
}

// Repeat inquiry on an open deal.
function noteBody(lead, ownerId, nowMs, cfg = config) {
  const properties = {
    hs_timestamp: new Date(nowMs).toISOString(),
    hs_note_body: `<p><strong>Repeat inquiry via ${escapeHtml(cfg.channelLabels[lead.channel])}</strong></p><p>${htmlLines(leadDetails(lead, cfg))}</p>`,
  };
  if (ownerId) properties.hubspot_owner_id = ownerId;
  return { properties };
}

function reviewTaskBody(lead, displayName, contactIds, ownerId, nowMs, reason, cfg = config) {
  const properties = {
    hs_timestamp: new Date(nowMs + cfg.callbackMinutes * 60000).toISOString(),
    hs_task_subject: `Check possible duplicate, then call back: ${displayName || 'new lead'}`,
    hs_task_body: htmlLines([`Not merged automatically: ${reason}.`].concat(leadDetails(lead, cfg))),
    hs_task_status: 'NOT_STARTED',
    hs_task_priority: 'HIGH',
    hs_task_type: 'TODO',
  };
  if (ownerId) properties.hubspot_owner_id = ownerId;
  return { properties, associations: contactIds.map((id) => assoc(id, TASK_TO_CONTACT)) };
}

// Open deal of this contact in our pipeline (any stage except the closed ones).
function openDealSearchBody(contactId, cfg = config) {
  return {
    filterGroups: [{
      filters: [
        { propertyName: 'associations.contact', operator: 'EQ', value: String(contactId) },
        { propertyName: 'pipeline', operator: 'EQ', value: cfg.hubspot.pipelineId },
        { propertyName: 'dealstage', operator: 'NOT_IN', values: cfg.hubspot.closedStages },
      ],
    }],
    properties: ['dealname', 'dealstage', 'pipeline'],
    sorts: [{ propertyName: 'createdate', direction: 'DESCENDING' }],
    limit: 1,
  };
}

function askPhoneText(cfg = config) {
  return `Hi! This is ${cfg.business.name}. To request a viewing, send your name, phone number and question in one message, `
    + `for example: Anna Petrova +1 415 555 0100. Or tap "Share my phone" below. `
    + `An agent will call you back within ${cfg.callbackMinutes} minutes.`;
}

// A stranger who types someone's phone gets the same text whether or not that person is in the CRM.
// (Without a phone or email in the message, a sender learns only if their own chat is linked.)
function replyText(lead, cfg = config) {
  const n = lead.firstname ? ', ' + escapeHtml(lead.firstname) : '';
  const typed = !lead.trusted && Boolean(lead.phone || lead.email);
  return `Thank you${n}! Your request is in. An agent will call you back within ${cfg.callbackMinutes} minutes.`
    + (typed ? ' To write here without repeating your number, send /start and tap "Share my phone".' : '');
}

// What the website form shows. "Thank you" means the lead was accepted. The one exception is a bot that
// filled the hidden field: it gets the same answer, so it does not learn that it was stopped.
function websiteAnswer(result) {
  if (result.kind === 'lead' || result.reason === REASONS.honeypot) return { code: 200, body: { ok: true } };
  if (result.reason === REASONS.tooMany) return { code: 429, body: { ok: false, message: 'We already have several requests from you. Please try again in 10 minutes.' } };
  return { code: 422, body: { ok: false, message: 'Please check your phone or email. Add the country code to the phone, for example +1 415 555 0100.' } };
}

// ---------- the two n8n decision nodes ----------

const REASONS = {
  honeypot: 'honeypot field filled',
  noContact: 'no valid email, phone or Telegram ID',
  tooMany: 'too many requests from one sender',
};

// n8n node "Clean and check lead": one incoming request -> { kind: 'lead' | 'start' | 'drop', ... }.
// ctx = { nowMs, state } where state is the workflow static data used by the rate limit.
function cleanAndCheck(channel, input, ctx = {}, cfg = config) {
  const result = { channel, ...checkRequest(channel, input, ctx, cfg) };
  if (channel === 'website') result.answer = websiteAnswer(result);
  return result;
}

// One home connection has a whole /64 block of IPv6 addresses, so they count as one sender.
function ipKey(ip) {
  if (!ip.includes(':') || ip.includes('.')) return ip;
  const [head, tail] = ip.split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = tail === undefined ? left : [...left, ...Array(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right];
  return groups.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '').toLowerCase()).join(':') + '::/64';
}

function checkRequest(channel, input, ctx, cfg) {
  let raw = {};
  let chatId = '';
  let senderKey = '';
  let limit = cfg.limits.perSenderPer10Min;
  const refusal = () => {
    if (!senderKey || !ctx.state) return null;
    const r = throttle(ctx.state, senderKey, ctx.nowMs || Date.now(), limit, 600000);
    if (r.allowed) return null;
    if (channel === 'telegram' && r.firstRefusal) return { kind: 'start', chatId, replyText: 'That is a lot of messages at once. Please wait 10 minutes and write again.' };
    return { kind: 'drop', reason: REASONS.tooMany };
  };
  if (channel === 'telegram') {
    const t = fromTelegram(input);
    if (t.kind === 'ignore') return { kind: 'drop', reason: 'not a private text or contact message' };
    chatId = t.chatId;
    senderKey = 'tg:' + t.telegramId;
    limit = cfg.limits.perTelegramUserPer10Min;
    if (t.kind === 'start') return refusal() || { kind: 'start', chatId, replyText: askPhoneText(cfg) };
    raw = t.raw.name ? t.raw : { ...t.raw, name: t.profileName, nameSource: 'profile' };
  } else if (channel === 'ghl') {
    let resp = input;
    if (input && typeof input.statusCode === 'number') {
      // Full HTTP response of GET /contacts/{id}: a bad or forged id is dropped quietly,
      // anything else that is not 2xx stops the run so the error alert fires.
      const sc = input.statusCode;
      if (sc === 400 || sc === 404 || sc === 422) return { kind: 'drop', reason: `GoHighLevel contact not found (${sc})` };
      if (sc < 200 || sc >= 300) throw new Error(`GoHighLevel API answered ${sc}`);
      resp = input.body;
    }
    const g = fromGhlContact(resp, cfg);
    if (!g.ok) return { kind: 'drop', reason: g.reason };
    raw = g.raw;
    senderKey = 'ghl:' + g.raw.ghlContactId;
  } else {
    const body = (input && input.body) || {};
    if (body.hr_ref2) return { kind: 'drop', reason: REASONS.honeypot };
    raw = { name: body.name, email: body.email, phone: body.phone, message: body.message };
    const h = (input && input.headers) || {};
    // The last address is the one added by the proxy next to n8n; earlier ones can be forged by the sender.
    const ip = asText(h['x-forwarded-for']).split(',').pop().trim() || asText(h['x-real-ip']).trim() || 'unknown';
    senderKey = 'web:' + ipKey(ip.slice(0, 45));
  }
  const lead = normalizeLead(raw, channel);
  if (!hasKey(lead)) return { kind: 'drop', reason: REASONS.noContact };
  return refusal() || { kind: 'lead', lead, chatId, searchBody: contactSearchBody(lead, cfg) };
}

// n8n node "Decide: new or known": lead + HubSpot search results -> the plan and every request body.
// Association IDs are added in the HTTP nodes, because the contact and deal IDs exist only after they are created.
function decide(request, searchResults, chatId, nowMs, cfg = config, turns = {}) {
  let lead = request;
  const matches = matchContacts(lead, searchResults, cfg);
  const plan = planActions(lead, matches, cfg);
  const all = [].concat(matches.byEmail, matches.byPhone, matches.byTelegram);
  const found = plan.contactId ? all.find((c) => c.id === plan.contactId) : null;
  // A conflict goes to the owner of a matching contact. Asking for a phone does not use up a turn.
  const known = found || (plan.action === 'review' && all.find((c) => c.ownerId)) || {};
  const ownerId = plan.action === 'ask_phone' ? '' : pickOwner(cfg.hubspot.owners, known.ownerId, turns);
  const displayName = (found && [found.firstname, found.lastname].filter(Boolean).join(' ')) || lead.name || 'New lead';
  const remarks = (lead.remarks || []).concat(found ? detailsToConfirm(lead, found) : []);
  if (lead.channel === 'telegram' && !lead.trusted && (lead.phone || lead.email)) remarks.push('Typed in Telegram, the chat is not linked to the contact');
  lead = { ...lead, remarks };
  const out = {
    action: plan.action,
    reason: plan.reason || '',
    lead,
    chatId: chatId || '',
    ownerId,
    displayName,
    replyText: plan.action === 'ask_phone' ? askPhoneText(cfg) : replyText(lead, cfg),
  };
  if (plan.action === 'create') {
    out.createRequest = contactCreateRequest(lead, ownerId, cfg);
    out.newContactProperties = newContactProperties(lead, ownerId, cfg);
    out.deal = dealBody(lead, displayName, ownerId, cfg);
    out.task = taskBody(lead, displayName, ownerId, nowMs, cfg);
  } else if (plan.action === 'known') {
    out.contactId = plan.contactId;
    out.updateProperties = contactUpdateProperties(lead, found, ownerId, cfg);
    out.openDealSearch = openDealSearchBody(plan.contactId, cfg);
    out.note = noteBody(lead, ownerId, nowMs, cfg);
    out.deal = dealBody(lead, displayName, ownerId, cfg); // used only when there is no open deal
    out.task = taskBody(lead, displayName, ownerId, nowMs, cfg);
  } else if (plan.action === 'review') {
    out.contactIds = plan.contactIds;
    out.reviewTask = reviewTaskBody(lead, displayName, plan.contactIds, ownerId, nowMs, plan.reason, cfg);
  }
  return out;
}

module.exports = {
  asText, cleanText, cleanName, splitName, normalizeEmail, normalizePhone, normalizeTelegramId, escapeHtml,
  parseTelegramText, fromTelegram, fromGhlContact, normalizeLead, hasKey, throttle,
  contactSearchBody, toContact, matchContacts, planActions, pickOwner,
  assoc, contactCreateRequest, newContactProperties, detailsToConfirm, contactUpdateProperties,
  dealBody, taskBody, noteBody, reviewTaskBody, openDealSearchBody, askPhoneText, replyText, websiteAnswer,
  cleanAndCheck, decide,
};
