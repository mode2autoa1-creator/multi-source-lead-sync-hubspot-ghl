// In-memory stand-in for the few HubSpot CRM v3 endpoints the workflow calls.
// It checks the request shapes the same way the real API would reject them, so the
// offline scenario test also catches a wrong body, a wrong association type or a duplicate.
const ASSOCIATION_RULES = {
  deals: { 3: 'contacts' },
  tasks: { 204: 'contacts', 216: 'deals' },
  notes: { 202: 'contacts', 214: 'deals' },
};

class FakeHubSpot {
  constructor(cfg) {
    this.cfg = cfg;
    this.store = { contacts: [], deals: [], tasks: [], notes: [] };
    this.seq = 100;
    this.calls = [];
  }

  newId() { this.seq += 1; return String(this.seq); }

  fail(code, message) { const e = new Error(`${code} ${message}`); e.status = code; throw e; }

  checkAssociations(objectType, associations) {
    for (const a of associations || []) {
      const t = a.types && a.types[0];
      if (!t || t.associationCategory !== 'HUBSPOT_DEFINED') this.fail(400, 'association category');
      const target = ASSOCIATION_RULES[objectType][t.associationTypeId];
      if (!target) this.fail(400, `association type ${t.associationTypeId} not valid for ${objectType}`);
      if (!this.store[target].some((r) => r.id === String(a.to.id))) this.fail(400, `${target} ${a.to.id} does not exist`);
    }
  }

  checkUnique(props, exceptId) {
    const tg = this.cfg.hubspot.telegramIdProperty;
    for (const c of this.store.contacts) {
      if (c.id === exceptId) continue;
      if (props.email && c.properties.email && c.properties.email.toLowerCase() === props.email.toLowerCase()) this.fail(409, 'Contact already exists');
      if (props[tg] && c.properties[tg] === props[tg]) this.fail(400, `${tg} must be unique`);
    }
  }

  checkLeadChannel(props) {
    const p = this.cfg.hubspot.leadChannelProperty;
    if (p in props && !Object.values(this.cfg.hubspot.leadChannelValues).includes(props[p])) this.fail(400, `invalid option for ${p}: ${props[p]}`);
  }

  post(path, body) {
    this.calls.push(['POST', path]);
    if (path === '/crm/v3/objects/contacts/search') return this.searchContacts(body);
    if (path === '/crm/v3/objects/contacts/batch/upsert') return this.upsertContacts(body);
    if (path === '/crm/v3/objects/contacts') return this.createContact(body);
    if (path === '/crm/v3/objects/deals/search') return this.searchDeals(body);
    const m = path.match(/^\/crm\/v3\/objects\/(deals|tasks|notes)$/);
    if (m) return this.createObject(m[1], body);
    return this.fail(404, 'unknown path ' + path);
  }

  patch(path, body) {
    this.calls.push(['PATCH', path]);
    const m = path.match(/^\/crm\/v3\/objects\/contacts\/(\d+)$/);
    if (!m) return this.fail(404, 'unknown path ' + path);
    const c = this.store.contacts.find((x) => x.id === m[1]);
    if (!c) return this.fail(404, 'contact not found');
    const props = (body && body.properties) || {};
    if (!Object.keys(props).length) this.fail(400, 'empty properties');
    this.checkUnique(props, c.id);
    this.checkLeadChannel(props);
    Object.assign(c.properties, props);
    return { id: c.id, properties: c.properties };
  }

  searchContacts(body) {
    if (this.searchLag) return { total: 0, results: [] }; // a new contact is not indexed yet
    const groups = body.filterGroups || [];
    if (!groups.length || groups.length > 5) this.fail(400, 'filterGroups');
    const tg = this.cfg.hubspot.telegramIdProperty;
    const value = (c, prop) => (prop === 'email' ? String(c.properties.email || '').toLowerCase() : String(c.properties[prop] || ''));
    const results = this.store.contacts.filter((c) => groups.some((g) => g.filters.every((f) => {
      if (f.operator !== 'EQ') this.fail(400, 'operator');
      if (!['email', 'phone', tg].includes(f.propertyName)) this.fail(400, 'unexpected property ' + f.propertyName);
      const v = f.propertyName === 'email' ? String(f.value).toLowerCase() : String(f.value);
      return value(c, f.propertyName) === v;
    })));
    return { total: results.length, results: results.slice(0, body.limit || 10).map((c) => ({ id: c.id, properties: { ...c.properties } })) };
  }

  createContact(body) {
    const props = { ...(body.properties || {}) };
    this.checkUnique(props);
    this.checkLeadChannel(props);
    const c = { id: this.newId(), properties: props };
    this.store.contacts.push(c);
    return { id: c.id, properties: { ...props } };
  }

  upsertContacts(body) {
    const input = body.inputs && body.inputs[0];
    if (!input || input.idProperty !== 'email' || !input.id) this.fail(400, 'upsert input');
    const existing = this.store.contacts.find((c) => String(c.properties.email || '').toLowerCase() === input.id.toLowerCase());
    if (existing) {
      this.checkLeadChannel(input.properties || {});
      Object.assign(existing.properties, input.properties || {});
      return { status: 'COMPLETE', results: [{ id: existing.id, properties: { ...existing.properties }, new: false }] };
    }
    const created = this.createContact({ properties: { ...(input.properties || {}), email: input.id } });
    return { status: 'COMPLETE', results: [{ id: created.id, properties: created.properties, new: true }] };
  }

  createObject(type, body) {
    const props = (body && body.properties) || {};
    if (type === 'deals' && (!props.dealname || !props.pipeline || !props.dealstage)) this.fail(400, 'deal needs dealname, pipeline, dealstage');
    if ((type === 'tasks' || type === 'notes') && !props.hs_timestamp) this.fail(400, 'hs_timestamp is required');
    this.checkAssociations(type, body.associations);
    const rec = { id: this.newId(), properties: { ...props }, associations: body.associations || [] };
    this.store[type].push(rec);
    return { id: rec.id, properties: rec.properties };
  }

  searchDeals(body) {
    const f = (body.filterGroups && body.filterGroups[0] && body.filterGroups[0].filters) || [];
    const get = (name) => f.find((x) => x.propertyName === name);
    const byContact = get('associations.contact');
    const pipeline = get('pipeline');
    const stage = get('dealstage');
    if (!byContact || byContact.operator !== 'EQ' || !pipeline || !stage || stage.operator !== 'NOT_IN') this.fail(400, 'deal search filters');
    const results = this.store.deals.filter((d) => d.associations.some((a) => String(a.to.id) === String(byContact.value))
      && d.properties.pipeline === pipeline.value && !stage.values.includes(d.properties.dealstage));
    return { total: results.length, results: results.slice(0, body.limit || 10).map((d) => ({ id: d.id, properties: { ...d.properties } })) };
  }
}

module.exports = { FakeHubSpot };
