'use strict';

// .agents/config.json: project settings a team shares and commits (allowlisted remotes, cost
// cascade, benchmark harnesses). Runtime state lives in .agents/manifest.json and .agents/memory/.
// Agents may not edit it with their file tools: pre-tool-use.sh protects it.

const fs = require('fs');
const path = require('path');

const configPath = (root) => path.join(root, '.agents', 'config.json');

function readConfig(root) {
  const file = configPath(root);
  if (!fs.existsSync(file)) return {};
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch (e) {
    throw new Error(`.agents/config.json is not valid JSON (${e.message}). Fix it, then run the command again.`);
  }
}

function writeConfig(root, value) {
  fs.mkdirSync(path.dirname(configPath(root)), { recursive: true });
  fs.writeFileSync(configPath(root), `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

module.exports = { configPath, readConfig, writeConfig };
