const path = require('path');
const Project = require('../models/Project');
const ChatLog = require('../models/ChatLog');
const { writeFileContent, createDirectory, readFileContent, scanDirectory } = require('../utils/fileSystem');
const { executeCommand } = require('../utils/terminal');

// ─── Constants ────────────────────────────────────────────────────────────────

const AI_API_URL = 'https://api.anthropic.com/v1/messages';
const AI_MODEL   = 'claude-sonnet-4-20250514';
const MAX_TOKENS = 8000;

// ─── System Prompt ────────────────────────────────────────────────────────────

/**
 * Builds the system prompt that instructs the LLM to respond ONLY in the
 * strict JSON schema this backend can parse. The schema is injected as a
 * literal example so the model has zero ambiguity about the expected shape.
 *
 * @param {object} project       - The Mongoose Project document.
 * @param {string} fileTreeText  - Pre-serialised file tree string for context.
 * @returns {string}
 */
const buildSystemPrompt = (project, fileTreeText) => `
You are an expert software engineer embedded inside a Mobile-First Local IDE running on Termux (Android).
Your ONLY job is to generate code and file system instructions in a strict, machine-parseable JSON format.

## ABSOLUTE RULES
1. You MUST respond with a single, valid JSON object. No markdown fences. No prose before or after it.
2. The JSON root must contain exactly two keys: "reasoning" and "actions".
3. "reasoning" is a plain string explaining what you are about to do (max 300 chars).
4. "actions" is an ordered array of action objects. The backend executes them sequentially.
5. Never produce partial JSON. Never truncate a file's content mid-way.
6. Never use placeholders like "// ... rest of code". Always emit the complete file content.
7. If a user request is unclear or cannot be safely fulfilled, still respond with valid JSON — use a single action of type "message" to explain why.

## AVAILABLE ACTION TYPES
Each object in the "actions" array must have a "type" field and the corresponding fields below:

### Write or create a file
{
  "type": "write_file",
  "path": "relative/path/from/project/root/filename.ext",
  "content": "complete raw file content as a string"
}

### Create a directory
{
  "type": "create_dir",
  "path": "relative/path/from/project/root"
}

### Run a terminal command (scoped to project root)
{
  "type": "run_command",
  "command": "the shell command to run",
  "description": "one-line human explanation of what this command does"
}

### Send a plain message (no file system changes)
{
  "type": "message",
  "content": "plain text reply to the user"
}

## PROJECT CONTEXT
- Project name : ${project.name}
- Project root : ${project.rootPath}
- Current file tree:
${fileTreeText || '(empty project — no files yet)'}

## RESPONSE FORMAT EXAMPLE
{
  "reasoning": "Creating a React app scaffold with entry point and main component.",
  "actions": [
    { "type": "create_dir", "path": "src" },
    { "type": "write_file", "path": "src/index.js", "content": "import React from 'react';\nimport ReactDOM from 'react-dom';\nimport App from './App';\n\nReactDOM.render(<App />, document.getElementById('root'));" },
    { "type": "run_command", "command": "npm install", "description": "Install project dependencies" },
    { "type": "message", "content": "Scaffold created. Run npm start to launch the dev server." }
  ]
}
`.trim();

// ─── Prompt Assembler ─────────────────────────────────────────────────────────

/**
 * Converts the stored ChatLog history for a project into the messages array
 * format expected by the Anthropic API, then appends the new user message.
 *
 * @param {string} projectId
 * @param {string} newUserMessage
 * @returns {Promise<Array<{role: string, content: string}>>}
 */
const buildMessageHistory = async (projectId, newUserMessage) => {
  const logs = await ChatLog.find({ projectId })
    .sort({ timestamp: 1 })
    .lean();

  const messages = logs
    .filter((log) => log.role === 'user' || log.role === 'assistant')
    .map((log) => ({ role: log.role, content: log.content }));

  messages.push({ role: 'user', content: newUserMessage });
  return messages;
};

// ─── File Tree Serialiser ─────────────────────────────────────────────────────

/**
 * Converts the nested file tree object into an indented text representation
 * that fits cleanly inside the system prompt without excessive token cost.
 *
 * @param {object} node    - Tree node from scanDirectory()
 * @param {number} depth   - Current indentation depth
 * @returns {string}
 */
const serialiseTree = (node, depth = 0) => {
  const indent = '  '.repeat(depth);
  const prefix = node.type === 'directory' ? '📁' : '📄';
  let result = `${indent}${prefix} ${node.name}\n`;

  if (node.children && node.children.length > 0) {
    for (const child of node.children) {
      result += serialiseTree(child, depth + 1);
    }
  }
  return result;
};

// ─── JSON Response Parser ─────────────────────────────────────────────────────

/**
 * Robustly extracts and parses the LLM's JSON response.
 *
 * Handles four common LLM degraded-output cases:
 *   1. Perfect JSON string  → parse directly
 *   2. JSON wrapped in ```json ... ``` fences  → strip fences, parse
 *   3. JSON embedded inside surrounding prose  → extract via brace matching
 *   4. Trailing commas / single-quoted strings → attempt light repair, parse
 *
 * @param {string} rawText - The raw string from the LLM response.
 * @returns {{ reasoning: string, actions: Array }}
 * @throws {Error} if the text cannot be recovered into valid JSON.
 */
const parseAIResponse = (rawText) => {
  if (!rawText || typeof rawText !== 'string') {
    throw new Error('AI returned an empty or non-string response.');
  }

  let text = rawText.trim();

  // ── Strategy 1: Direct parse ──────────────────────────────────────────────
  try {
    const parsed = JSON.parse(text);
    return validateParsedResponse(parsed);
  } catch (_) { /* fall through */ }

  // ── Strategy 2: Strip markdown fences ────────────────────────────────────
  const fenceMatch = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch) {
    try {
      const parsed = JSON.parse(fenceMatch[1].trim());
      return validateParsedResponse(parsed);
    } catch (_) { /* fall through */ }
  }

  // ── Strategy 3: Extract outermost JSON object via brace matching ──────────
  const firstBrace = text.indexOf('{');
  const lastBrace  = text.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    const extracted = text.slice(firstBrace, lastBrace + 1);
    try {
      const parsed = JSON.parse(extracted);
      return validateParsedResponse(parsed);
    } catch (_) { /* fall through */ }

    // ── Strategy 4: Light repair — trailing commas, single quotes ──────────
    try {
      const repaired = extracted
        .replace(/,\s*([}\]])/g, '$1')          // trailing commas
        .replace(/([{,]\s*)'([^']+)'\s*:/g, '$1"$2":')  // single-quoted keys
        .replace(/:\s*'([^']*)'/g, ': "$1"');   // single-quoted values
      const parsed = JSON.parse(repaired);
      return validateParsedResponse(parsed);
    } catch (_) { /* fall through */ }
  }

  // ── Total failure: wrap in a message action so the caller always gets ─────
  // a valid structure instead of crashing the endpoint.
  console.error('[ORCHESTRATOR] Could not parse AI response. Raw output:', text.slice(0, 500));
  return {
    reasoning: 'AI response could not be parsed as valid JSON. Raw content returned as message.',
    actions: [
      {
        type: 'message',
        content: `The AI returned a response that could not be parsed.\n\nRaw output:\n${text.slice(0, 2000)}`,
      },
    ],
  };
};

/**
 * Validates the structural shape of the parsed AI response and sets safe defaults.
 * @param {object} parsed
 * @returns {{ reasoning: string, actions: Array }}
 */
const validateParsedResponse = (parsed) => {
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('Parsed value is not an object.');
  }

  const reasoning = typeof parsed.reasoning === 'string'
    ? parsed.reasoning
    : 'No reasoning provided.';

  if (!Array.isArray(parsed.actions)) {
    throw new Error('Missing or invalid "actions" array.');
  }

  // Validate each action has at minimum a "type" field
  const actions = parsed.actions.map((action, i) => {
    if (!action || typeof action.type !== 'string') {
      throw new Error(`Action at index ${i} is missing a valid "type" field.`);
    }
    return action;
  });

  return { reasoning, actions };
};

// ─── Action Executor ──────────────────────────────────────────────────────────

/**
 * Iterates through the validated actions array and executes each one.
 * Collects a structured result log for every action — successes and failures.
 *
 * @param {Array}  actions      - Validated actions from parseAIResponse().
 * @param {object} project      - Mongoose Project document.
 * @returns {Promise<Array>}    - Execution log array.
 */
const executeActions = async (actions, project) => {
  const executionLog = [];

  for (const action of actions) {
    const logEntry = {
      type: action.type,
      status: 'pending',
      detail: {},
    };

    try {
      switch (action.type) {

        // ── write_file ──────────────────────────────────────────────────────
        case 'write_file': {
          if (!action.path || typeof action.path !== 'string') {
            throw new Error('"path" is required for write_file action.');
          }
          if (action.content === undefined || action.content === null) {
            throw new Error('"content" is required for write_file action.');
          }

          // Resolve relative path against project root, then validate
          const absPath = path.resolve(project.rootPath, action.path);
          assertInsideProject(absPath, project.rootPath);

          await writeFileContent(absPath, action.content);

          logEntry.status = 'success';
          logEntry.detail = { path: absPath, bytes: Buffer.byteLength(action.content, 'utf8') };
          break;
        }

        // ── create_dir ──────────────────────────────────────────────────────
        case 'create_dir': {
          if (!action.path || typeof action.path !== 'string') {
            throw new Error('"path" is required for create_dir action.');
          }

          const absPath = path.resolve(project.rootPath, action.path);
          assertInsideProject(absPath, project.rootPath);

          await createDirectory(absPath);

          logEntry.status = 'success';
          logEntry.detail = { path: absPath };
          break;
        }

        // ── run_command ─────────────────────────────────────────────────────
        case 'run_command': {
          if (!action.command || typeof action.command !== 'string') {
            throw new Error('"command" is required for run_command action.');
          }

          const result = await executeCommand(
            project._id.toString(),
            action.command,
            { timeoutMs: 5 * 60 * 1000 }
          );

          logEntry.status = result.success ? 'success' : 'failed';
          logEntry.detail = {
            command: result.command,
            exitCode: result.exitCode,
            stdout: result.stdout.slice(0, 4000),
            stderr: result.stderr.slice(0, 2000),
            timedOut: result.timedOut,
            description: action.description || '',
          };
          break;
        }

        // ── message ─────────────────────────────────────────────────────────
        case 'message': {
          logEntry.status = 'success';
          logEntry.detail = { content: action.content || '' };
          break;
        }

        // ── unknown action type ──────────────────────────────────────────────
        default: {
          logEntry.status = 'skipped';
          logEntry.detail = { reason: `Unknown action type: "${action.type}"` };
        }
      }
    } catch (err) {
      logEntry.status = 'error';
      logEntry.detail = { error: err.message };
      console.error(`[ORCHESTRATOR] Action "${action.type}" failed:`, err.message);
    }

    executionLog.push(logEntry);
  }

  return executionLog;
};

/**
 * Guards against path traversal in AI-generated paths.
 * @param {string} absPath      - Resolved absolute path.
 * @param {string} projectRoot  - Project root from the DB record.
 */
const assertInsideProject = (absPath, projectRoot) => {
  const resolvedRoot = path.resolve(projectRoot);
  if (!absPath.startsWith(resolvedRoot + path.sep) && absPath !== resolvedRoot) {
    throw new Error(
      `Security: AI-generated path "${absPath}" is outside project root "${resolvedRoot}".`
    );
  }
};

// ─── AI API Caller ────────────────────────────────────────────────────────────

/**
 * Sends the assembled prompt to the Anthropic API and returns the raw text
 * content of the first response message.
 *
 * @param {string} systemPrompt
 * @param {Array}  messages
 * @returns {Promise<string>}
 */
const callAI = async (systemPrompt, messages) => {
  const apiKey = process.env.AI_API_KEY;
  if (!apiKey) {
    throw new Error('AI_API_KEY is not set in .env');
  }

  const body = {
    model: AI_MODEL,
    max_tokens: MAX_TOKENS,
    system: systemPrompt,
    messages,
  };

  const response = await fetch(AI_API_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`AI API error ${response.status}: ${errorText}`);
  }

  const data = await response.json();

  // Extract the text block from the response content array
  const textBlock = data.content && data.content.find((b) => b.type === 'text');
  if (!textBlock || typeof textBlock.text !== 'string') {
    throw new Error('AI API returned no usable text content in response.');
  }

  return textBlock.text;
};

// ─── Main Orchestrator Function ───────────────────────────────────────────────

/**
 * Full orchestration pipeline for one user message turn:
 *
 *   1. Load project + file tree from disk
 *   2. Build system prompt with project context
 *   3. Load chat history from MongoDB + append new message
 *   4. Call the AI API
 *   5. Parse the AI's structured JSON response
 *   6. Save both user message and AI response to MongoDB
 *   7. Execute each action sequentially
 *   8. Return the full execution log to the caller
 *
 * @param {string} projectId    - MongoDB ObjectId string of the target project.
 * @param {string} userMessage  - The raw natural language message from the user.
 * @returns {Promise<{
 *   reasoning: string,
 *   actions: Array,
 *   executionLog: Array,
 *   rawAIResponse: string,
 * }>}
 */
const orchestrate = async (projectId, userMessage) => {
  // ── 1. Load project ────────────────────────────────────────────────────────
  const project = await Project.findById(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  // ── 2. Build file tree context ────────────────────────────────────────────
  let fileTreeText = '(could not read file tree)';
  try {
    const tree = await scanDirectory(project.rootPath);
    fileTreeText = serialiseTree(tree).trim();
  } catch (treeErr) {
    console.warn('[ORCHESTRATOR] File tree scan failed:', treeErr.message);
  }

  // ── 3. Build system prompt ────────────────────────────────────────────────
  const systemPrompt = buildSystemPrompt(project, fileTreeText);

  // ── 4. Build message history ──────────────────────────────────────────────
  const messages = await buildMessageHistory(projectId, userMessage);

  // ── 5. Call the AI ────────────────────────────────────────────────────────
  const rawAIResponse = await callAI(systemPrompt, messages);

  // ── 6. Parse AI response ──────────────────────────────────────────────────
  const { reasoning, actions } = parseAIResponse(rawAIResponse);

  // ── 7. Persist chat logs to MongoDB Atlas ─────────────────────────────────
  await ChatLog.create({ projectId, role: 'user', content: userMessage });
  await ChatLog.create({ projectId, role: 'assistant', content: rawAIResponse });

  // ── 8. Execute actions ────────────────────────────────────────────────────
  const executionLog = await executeActions(actions, project);

  return {
    reasoning,
    actions,
    executionLog,
    rawAIResponse,
  };
};

module.exports = {
  orchestrate,
  parseAIResponse,
  buildSystemPrompt,
  executeActions,
  serialiseTree,
};
