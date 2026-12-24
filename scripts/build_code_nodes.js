// Builds the code of the two n8n Code nodes from src/, so the code that runs in n8n is the code
// covered by the tests. Each node gets the config plus only the functions it uses.
// Print one node:  node scripts/build_code_nodes.js "Clean and check lead"
const fs = require('fs');
const path = require('path');
const defaultConfig = require('../src/config.js');

const NODES = {
  'Clean and check lead': {
    entry: 'cleanAndCheck',
    code: `// The GoHighLevel branch arrives as a full HTTP response, Telegram as an update, the form as a webhook request.
const input = $input.first().json;
const channel = typeof input.statusCode === 'number' ? 'ghl' : (input.update_id || input.message ? 'telegram' : 'website');
const memory = $getWorkflowStaticData('global');
memory.hits = memory.hits || {};
return [{ json: cleanAndCheck(channel, input, { nowMs: Date.now(), state: memory.hits }, config) }];`,
  },
  'Decide: new or known': {
    entry: 'decide',
    code: `const request = $('Clean and check lead').first().json;
const found = $input.first().json.results || [];
const memory = $getWorkflowStaticData('global');
memory.owners = memory.owners || {};
return [{ json: decide(request.lead, found, request.chatId, Date.now(), config, memory.owners) }];`,
  },
};

// Top-level functions and constants of the core file, each with the comment right above it.
function readBlocks() {
  const lines = fs.readFileSync(path.join(__dirname, '../src/dedupe_core.js'), 'utf8').split('\n');
  const blocks = [];
  let comment = [];
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^(?:function|const) (\w+)/);
    if (/^module\.exports/.test(lines[i])) break;
    if (!m) {
      comment = lines[i].startsWith('//') && !lines[i].startsWith('// ---') ? comment.concat(lines[i]) : [];
      continue;
    }
    const start = i;
    if (lines[i].endsWith('{')) while (!/^\};?$/.test(lines[i])) i += 1;
    if (m[1] !== 'config') blocks.push({ name: m[1], text: comment.concat(lines.slice(start, i + 1)).join('\n') });
    comment = [];
  }
  return blocks;
}

function buildCodeNode(nodeName, config = defaultConfig) {
  const { entry, code } = NODES[nodeName];
  const blocks = readBlocks();
  const used = new Set();
  const visit = (name) => {
    if (used.has(name)) return;
    used.add(name);
    const { text } = blocks.find((b) => b.name === name);
    for (const b of blocks) if (new RegExp(`\\b${b.name}\\b`).test(text.replace(/^\s*\/\/.*$/gm, ''))) visit(b.name);
  };
  visit(entry);
  return [
    `// Settings: the only part that changes between projects.\nconst config = ${JSON.stringify(config, null, 2)};`,
    '// Generated from src/dedupe_core.js by scripts/build_code_nodes.js. Edit there, run the tests, then rebuild.',
    ...blocks.filter((b) => used.has(b.name)).map((b) => b.text),
    `// ---------- this node ----------\n${code}`,
  ].join('\n\n') + '\n';
}

module.exports = { NODES, buildCodeNode };

if (require.main === module) {
  if (!NODES[process.argv[2]]) {
    console.error('Usage: node scripts/build_code_nodes.js "<node name>"\nNodes: ' + Object.keys(NODES).join(', '));
    process.exit(1);
  }
  process.stdout.write(buildCodeNode(process.argv[2]));
}
