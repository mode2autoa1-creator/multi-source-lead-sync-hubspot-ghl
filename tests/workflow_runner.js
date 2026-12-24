// Runs an exported n8n workflow offline: follows its real connections, executes its real Code nodes
// and evaluates its real expressions. HTTP requests go to FakeHubSpot, Telegram messages are collected.
const get = (obj, path) => path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

class WorkflowRunner {
  constructor(workflow, { hubspot, ghlContacts = {}, configure = (code) => code }) {
    this.nodes = Object.fromEntries(workflow.nodes.map((n) => [n.name, n]));
    this.connections = workflow.connections;
    this.hubspot = hubspot;
    this.ghlContacts = ghlContacts;
    this.configure = configure;
    this.staticData = {};
    this.messages = [];
    this.ghlStatuses = []; // answers of a struggling GoHighLevel API, used up one by one
  }

  run(triggerName, json) {
    this.out = {};
    this.path = [];
    this.answer = null;
    const $ = (name) => {
      if (!(name in this.out)) throw new Error(`node "${name}" has not run`);
      return { first: () => ({ json: this.out[name] }) };
    };
    const value = (v, $json) => {
      if (typeof v !== 'string' || !v.startsWith('=')) return v;
      const m = v.match(/^=\{\{([\s\S]*)\}\}$/);
      if (!m || m[1].includes('}}')) throw new Error('not a single expression: ' + v);
      return new Function('$json', '$', `return (${m[1]});`)($json, $);
    };
    const holds = (conditions, $json) => conditions.conditions.every((c) => {
      const left = value(c.leftValue, $json);
      if (c.operator.operation === 'equals') return left === c.rightValue;
      if (c.operator.operation === 'gt') return Number(left) > c.rightValue;
      throw new Error('operator not supported: ' + c.operator.operation);
    });
    const trigger = this.nodes[triggerName];
    const filter = get(trigger, 'parameters.options.onlyRunIf');
    if (filter && value(filter, json) !== true) return this.path;

    this.checkResponseMode(trigger);

    const step = (name, input) => {
      const node = this.nodes[name];
      const p = node.parameters;
      let output = 0;
      let result = input;
      this.path.push(name);
      switch (node.type.split('.').pop()) {
        case 'webhook': case 'telegramTrigger': case 'errorTrigger': case 'noOp': case 'wait': break;
        case 'code': {
          const fn = new Function('$input', '$', '$getWorkflowStaticData', this.configure(p.jsCode));
          const items = fn({ first: () => ({ json: input }) }, $, () => this.staticData);
          if (!items.length) return;
          result = JSON.parse(JSON.stringify(items[0].json));
          break;
        }
        case 'switch': {
          const i = p.rules.values.findIndex((r) => holds(r.conditions, input));
          if (i < 0 && p.options.fallbackOutput !== 'extra') return;
          output = i < 0 ? p.rules.values.length : i;
          break;
        }
        case 'if': output = holds(p.conditions, input) ? 0 : 1; break;
        case 'httpRequest': result = this.http(p.method, value(p.url, input), p.sendBody ? JSON.parse(value(p.jsonBody, input)) : null); break;
        case 'respondToWebhook':
          this.answer = { code: value(p.options.responseCode, input), body: JSON.parse(value(p.responseBody, input)) };
          break;
        case 'telegram':
          result = { chatId: value(p.chatId, input), text: value(p.text, input), keyboard: p.replyMarkup };
          this.messages.push(result);
          break;
        default: throw new Error('node type not supported: ' + node.type);
      }
      this.out[name] = result;
      const links = get(this.connections[name] || {}, `main.${output}`) || [];
      for (const link of links) step(link.node, result);
    };
    step(triggerName, json);
    return this.path;
  }

  // n8n answers a webhook call with an error 500 when the response mode does not fit the nodes after it.
  checkResponseMode(trigger) {
    if (!trigger.type.endsWith('.webhook')) return;
    const seen = new Set();
    const walk = (name) => {
      if (seen.has(name)) return;
      seen.add(name);
      for (const output of (this.connections[name] || {}).main || []) for (const link of output || []) walk(link.node);
    };
    walk(trigger.name);
    const answers = [...seen].some((name) => this.nodes[name].type.endsWith('.respondToWebhook'));
    if (answers !== (trigger.parameters.responseMode === 'responseNode')) {
      throw new Error(`${trigger.name}: response mode does not fit the Respond to Webhook nodes after it`);
    }
  }

  http(method, url, body) {
    const u = new URL(url);
    if (u.hostname === 'services.leadconnectorhq.com') {
      if (this.ghlStatuses.length) { const statusCode = this.ghlStatuses.shift(); if (statusCode !== 200) return { statusCode, body: {} }; }
      const contact = this.ghlContacts[u.pathname.split('/').pop()];
      return contact ? { statusCode: 200, body: { contact } } : { statusCode: 400, body: { message: 'Contact not found' } };
    }
    if (u.hostname !== 'api.hubapi.com') throw new Error('unexpected host ' + u.hostname);
    return method === 'PATCH' ? this.hubspot.patch(u.pathname, body) : this.hubspot.post(u.pathname, body);
  }
}

module.exports = { WorkflowRunner };
