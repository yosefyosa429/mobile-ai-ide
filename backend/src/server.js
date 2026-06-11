require('dotenv').config();
const express = require('express');
const cors = require('cors');
const path = require('path');

const connectDB = require('./config/db');
const Project = require('./models/Project');
const ChatLog = require('./models/ChatLog');
const {
  scanDirectory,
  readFileContent,
  writeFileContent,
  createDirectory,
} = require('./utils/fileSystem');
const { executeCommand, streamCommand } = require('./utils/terminal');
const { orchestrate, parseAIResponse } = require('./services/aiOrchestrator');

// ─── Startup Validation ───────────────────────────────────────────────────────

if (!process.env.MONGO_URI) {
  console.error('[SERVER] FATAL: MONGO_URI is not defined in .env');
  process.exit(1);
}

if (!process.env.WORKSPACE_PATH) {
  console.error('[SERVER] FATAL: WORKSPACE_PATH is not defined in .env');
  process.exit(1);
}

// ─── Connect to MongoDB Atlas ─────────────────────────────────────────────────

connectDB();

// ─── Express App Setup ────────────────────────────────────────────────────────

const app = express();

app.use(cors());
app.use(express.json());

// ─── Health Check ─────────────────────────────────────────────────────────────

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', timestamp: new Date().toISOString() });
});

// ─── PROJECT ENDPOINTS ────────────────────────────────────────────────────────

/**
 * GET /api/projects
 * Returns all project records stored in MongoDB Atlas.
 */
app.get('/api/projects', async (req, res) => {
  try {
    const projects = await Project.find().sort({ createdAt: -1 });
    res.json({ success: true, data: projects });
  } catch (error) {
    console.error('[GET /api/projects]', error.message);
    res.status(500).json({ success: false, error: 'Failed to fetch projects.' });
  }
});

/**
 * POST /api/projects
 * Body: { name: string }
 * Creates a MongoDB record and the physical directory in WORKSPACE_PATH.
 */
app.post('/api/projects', async (req, res) => {
  const { name } = req.body;

  if (!name || typeof name !== 'string' || name.trim() === '') {
    return res.status(400).json({ success: false, error: 'Project name is required.' });
  }

  // Sanitise: allow only alphanumeric, hyphens, underscores
  const safeName = name.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  const projectPath = path.join(process.env.WORKSPACE_PATH, safeName);

  try {
    // Create the physical directory on disk first
    await createDirectory(projectPath);

    // Save the project record to MongoDB Atlas
    const project = await Project.create({ name: safeName, rootPath: projectPath });

    res.status(201).json({ success: true, data: project });
  } catch (error) {
    console.error('[POST /api/projects]', error.message);

    if (error.code === 11000) {
      return res.status(409).json({ success: false, error: 'A project with this name already exists.' });
    }

    res.status(500).json({ success: false, error: 'Failed to create project.' });
  }
});

// ─── FILE SYSTEM ENDPOINTS ────────────────────────────────────────────────────

/**
 * GET /api/files/browse?path=<absolute_path>
 * Scans the given directory and returns the file tree.
 * Falls back to WORKSPACE_PATH when no ?path is provided.
 */
app.get('/api/files/browse', async (req, res) => {
  const targetPath = req.query.path
    ? decodeURIComponent(req.query.path)
    : process.env.WORKSPACE_PATH;

  // Security: ensure the resolved path stays inside WORKSPACE_PATH
  const resolvedTarget = path.resolve(targetPath);
  const resolvedWorkspace = path.resolve(process.env.WORKSPACE_PATH);

  if (!resolvedTarget.startsWith(resolvedWorkspace)) {
    return res.status(403).json({
      success: false,
      error: 'Access denied: path is outside the workspace.',
    });
  }

  try {
    const tree = await scanDirectory(resolvedTarget);
    res.json({ success: true, data: tree });
  } catch (error) {
    console.error('[GET /api/files/browse]', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/files/read
 * Body: { filePath: string }
 * Returns the raw text content of the specified file.
 */
app.post('/api/files/read', async (req, res) => {
  const { filePath } = req.body;

  if (!filePath) {
    return res.status(400).json({ success: false, error: 'filePath is required.' });
  }

  // Security: ensure the file path stays inside WORKSPACE_PATH
  const resolvedFile = path.resolve(filePath);
  const resolvedWorkspace = path.resolve(process.env.WORKSPACE_PATH);

  if (!resolvedFile.startsWith(resolvedWorkspace)) {
    return res.status(403).json({
      success: false,
      error: 'Access denied: path is outside the workspace.',
    });
  }

  try {
    const content = await readFileContent(resolvedFile);
    res.json({ success: true, data: { filePath: resolvedFile, content } });
  } catch (error) {
    console.error('[POST /api/files/read]', error.message);
    res.status(400).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/files/write
 * Body: { filePath: string, content: string }
 * Writes or replaces text content in a local file.
 */
app.post('/api/files/write', async (req, res) => {
  const { filePath, content } = req.body;

  if (!filePath) {
    return res.status(400).json({ success: false, error: 'filePath is required.' });
  }

  if (content === undefined || content === null) {
    return res.status(400).json({ success: false, error: 'content is required.' });
  }

  // Security: ensure the file path stays inside WORKSPACE_PATH
  const resolvedFile = path.resolve(filePath);
  const resolvedWorkspace = path.resolve(process.env.WORKSPACE_PATH);

  if (!resolvedFile.startsWith(resolvedWorkspace)) {
    return res.status(403).json({
      success: false,
      error: 'Access denied: path is outside the workspace.',
    });
  }

  try {
    await writeFileContent(resolvedFile, content);
    res.json({ success: true, data: { filePath: resolvedFile } });
  } catch (error) {
    console.error('[POST /api/files/write]', error.message);
    res.status(500).json({ success: false, error: error.message });
  }
});

// ─── CHAT HISTORY ENDPOINTS ───────────────────────────────────────────────────

/**
 * GET /api/chat/history?projectId=<id>
 * Returns all chat log entries for a given project, ordered by timestamp.
 */
app.get('/api/chat/history', async (req, res) => {
  const { projectId } = req.query;

  if (!projectId) {
    return res.status(400).json({ success: false, error: 'projectId query parameter is required.' });
  }

  try {
    const logs = await ChatLog.find({ projectId }).sort({ timestamp: 1 });
    res.json({ success: true, data: logs });
  } catch (error) {
    console.error('[GET /api/chat/history]', error.message);
    res.status(500).json({ success: false, error: 'Failed to retrieve chat history.' });
  }
});

/**
 * POST /api/chat/history
 * Body: { projectId: string, role: 'user'|'assistant'|'system', content: string }
 * Saves a single chat message to MongoDB Atlas.
 */
app.post('/api/chat/history', async (req, res) => {
  const { projectId, role, content } = req.body;

  if (!projectId || !role || !content) {
    return res.status(400).json({
      success: false,
      error: 'projectId, role, and content are all required.',
    });
  }

  try {
    const log = await ChatLog.create({ projectId, role, content });
    res.status(201).json({ success: true, data: log });
  } catch (error) {
    console.error('[POST /api/chat/history]', error.message);

    if (error.name === 'ValidationError') {
      const messages = Object.values(error.errors).map((e) => e.message);
      return res.status(400).json({ success: false, error: messages.join(', ') });
    }

    res.status(500).json({ success: false, error: 'Failed to save chat message.' });
  }
});

/**
 * DELETE /api/chat/history?projectId=<id>
 * Clears all chat log entries for a given project.
 */
app.delete('/api/chat/history', async (req, res) => {
  const { projectId } = req.query;

  if (!projectId) {
    return res.status(400).json({ success: false, error: 'projectId query parameter is required.' });
  }

  try {
    const result = await ChatLog.deleteMany({ projectId });
    res.json({ success: true, data: { deletedCount: result.deletedCount } });
  } catch (error) {
    console.error('[DELETE /api/chat/history]', error.message);
    res.status(500).json({ success: false, error: 'Failed to clear chat history.' });
  }
});

// ─── TERMINAL EXECUTION ENDPOINTS ────────────────────────────────────────────

/**
 * POST /api/terminal/exec
 * Body: { projectId: string, command: string, timeoutMs?: number }
 *
 * Executes a single command synchronously inside the project directory and
 * returns the complete stdout/stderr once the process exits.
 * Use this for short-lived commands: echo, node -v, git status, ls, etc.
 */
app.post('/api/terminal/exec', async (req, res) => {
  const { projectId, command, timeoutMs } = req.body;

  if (!projectId || typeof projectId !== 'string' || projectId.trim() === '') {
    return res.status(400).json({ success: false, error: 'projectId is required.' });
  }

  if (!command || typeof command !== 'string' || command.trim() === '') {
    return res.status(400).json({ success: false, error: 'command is required.' });
  }

  try {
    const result = await executeCommand(projectId.trim(), command.trim(), {
      timeoutMs: typeof timeoutMs === 'number' ? timeoutMs : undefined,
    });

    const status = result.success ? 200 : 422;
    res.status(status).json({ success: result.success, data: result });
  } catch (error) {
    console.error('[POST /api/terminal/exec]', error.message);

    if (
      error.message.startsWith('Project not found') ||
      error.message.startsWith('Security violation') ||
      error.message.startsWith('Command blocked')
    ) {
      return res.status(403).json({ success: false, error: error.message });
    }

    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * GET /api/terminal/stream?projectId=<id>&command=<cmd>&timeoutMs=<ms>
 *
 * Streams real-time stdout/stderr as Server-Sent Events (SSE).
 * Use this for long-running commands: npm install, npm run build, git clone, etc.
 *
 * Event types emitted:
 *   { type: "stdout",  chunk: string }
 *   { type: "stderr",  chunk: string }
 *   { type: "exit",    exitCode: number, success: boolean, timedOut: boolean }
 *   { type: "error",   message: string }
 */
app.get('/api/terminal/stream', async (req, res) => {
  const { projectId, command, timeoutMs } = req.query;

  if (!projectId || projectId.trim() === '') {
    return res.status(400).json({ success: false, error: 'projectId query param is required.' });
  }

  if (!command || command.trim() === '') {
    return res.status(400).json({ success: false, error: 'command query param is required.' });
  }

  // Set SSE headers — must be set before any write
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no'); // Disable Nginx buffering if behind proxy
  res.flushHeaders();

  // Handle client disconnect: process is killed automatically via SIGTERM
  // because streamCommand's timeout guard handles cleanup.
  req.on('close', () => {
    console.log(`[SSE] Client disconnected mid-stream: ${command.trim()}`);
  });

  const parsedTimeout = parseInt(timeoutMs, 10);

  await streamCommand(
    projectId.trim(),
    decodeURIComponent(command.trim()),
    res,
    !isNaN(parsedTimeout) ? parsedTimeout : undefined
  );
});

/**
 * POST /api/terminal/validate
 * Body: { command: string }
 *
 * Dry-run check: returns whether a command would be blocked and what
 * the safe-transformed version looks like — without actually executing it.
 * Useful for the frontend to warn users before running commands.
 */
app.post('/api/terminal/validate', (req, res) => {
  const { command } = req.body;

  if (!command || typeof command !== 'string' || command.trim() === '') {
    return res.status(400).json({ success: false, error: 'command is required.' });
  }

  const { isBlocked, applySafeTransforms } = require('./utils/terminal');

  const raw = command.trim();
  const blocked = isBlocked(raw);

  if (blocked) {
    return res.json({
      success: true,
      data: {
        allowed: false,
        reason: 'Command matches a blocked pattern (destructive or privilege-escalating).',
        original: raw,
        transformed: null,
      },
    });
  }

  const transformed = applySafeTransforms(raw);

  res.json({
    success: true,
    data: {
      allowed: true,
      reason: transformed !== raw ? 'Command was rewritten to non-interactive form.' : 'Command is safe as-is.',
      original: raw,
      transformed,
    },
  });
});

// ─── AI ORCHESTRATOR ENDPOINTS ───────────────────────────────────────────────

/**
 * POST /api/ai/generate
 * Body: { projectId: string, message: string }
 *
 * The primary endpoint for all AI-driven code generation. Runs the full
 * orchestration pipeline:
 *   1. Loads project context and file tree
 *   2. Sends structured prompt to the AI API
 *   3. Parses the AI's JSON response
 *   4. Executes all file system and terminal actions
 *   5. Persists the conversation turn to MongoDB Atlas
 *   6. Returns reasoning, action definitions, and execution log
 *
 * Response shape:
 * {
 *   success: true,
 *   data: {
 *     reasoning: string,
 *     actions: Array,        // what the AI decided to do
 *     executionLog: Array,   // what actually happened on disk
 *     rawAIResponse: string  // full unparsed AI output for debugging
 *   }
 * }
 */
app.post('/api/ai/generate', async (req, res) => {
  const { projectId, message } = req.body;

  if (!projectId || typeof projectId !== 'string' || projectId.trim() === '') {
    return res.status(400).json({ success: false, error: 'projectId is required.' });
  }

  if (!message || typeof message !== 'string' || message.trim() === '') {
    return res.status(400).json({ success: false, error: 'message is required.' });
  }

  try {
    const result = await orchestrate(projectId.trim(), message.trim());

    // Determine overall success: all non-message actions must be success/skipped
    const criticalFailure = result.executionLog.some(
      (entry) => entry.status === 'error' && entry.type !== 'message'
    );

    res.status(criticalFailure ? 207 : 200).json({
      success: !criticalFailure,
      data: result,
    });
  } catch (error) {
    console.error('[POST /api/ai/generate]', error.message);

    if (error.message.startsWith('Project not found')) {
      return res.status(404).json({ success: false, error: error.message });
    }

    if (error.message.startsWith('AI_API_KEY')) {
      return res.status(500).json({ success: false, error: 'Server configuration error: AI API key is missing.' });
    }

    if (error.message.startsWith('AI API error')) {
      return res.status(502).json({ success: false, error: error.message });
    }

    res.status(500).json({ success: false, error: error.message });
  }
});

/**
 * POST /api/ai/parse
 * Body: { rawResponse: string }
 *
 * Utility endpoint: accepts a raw AI text string and runs it through
 * the JSON parser + validator without executing any actions.
 * Use this to debug AI output quality or test the parser in isolation.
 *
 * Response shape:
 * {
 *   success: true,
 *   data: { reasoning: string, actions: Array, actionCount: number }
 * }
 */
app.post('/api/ai/parse', (req, res) => {
  const { rawResponse } = req.body;

  if (!rawResponse || typeof rawResponse !== 'string' || rawResponse.trim() === '') {
    return res.status(400).json({ success: false, error: 'rawResponse is required.' });
  }

  try {
    const parsed = parseAIResponse(rawResponse.trim());
    res.json({
      success: true,
      data: {
        reasoning: parsed.reasoning,
        actions: parsed.actions,
        actionCount: parsed.actions.length,
      },
    });
  } catch (error) {
    res.status(422).json({
      success: false,
      error: `Parse failed: ${error.message}`,
      raw: rawResponse.slice(0, 500),
    });
  }
});

// ─── 404 Fallback ─────────────────────────────────────────────────────────────

app.use((req, res) => {
  res.status(404).json({ success: false, error: `Route ${req.method} ${req.path} not found.` });
});

// ─── Global Error Handler ─────────────────────────────────────────────────────

app.use((err, req, res, next) => {
  console.error('[UNHANDLED ERROR]', err.stack);
  res.status(500).json({ success: false, error: 'An unexpected server error occurred.' });
});

// ─── Start Server ─────────────────────────────────────────────────────────────

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`[SERVER] Mobile AI IDE backend running on port ${PORT}`);
  console.log(`[SERVER] Workspace path: ${process.env.WORKSPACE_PATH}`);
  console.log(`[SERVER] Health check: http://localhost:${PORT}/api/health`);
});
