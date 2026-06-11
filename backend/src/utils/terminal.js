const { spawn } = require('child_process');
const path = require('path');
const Project = require('../models/Project');

// ─── Constants ────────────────────────────────────────────────────────────────

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes for long-running installs

/**
 * Commands that require interactive TTY input and would stall execution
 * indefinitely if run without modification. These are either blocked outright
 * or transformed into their non-interactive equivalent below.
 */
const BLOCKED_COMMANDS = [
  /^\s*rm\s+-rf\s+\//, // rm -rf / — wipe root
  /^\s*rm\s+-rf\s+~/, // rm -rf ~ — wipe home
  /^\s*:(){ :|:& };:/, // fork bomb
  /^\s*dd\s+.*of=\/dev/, // raw disk write
  /^\s*mkfs/, // filesystem format
  /^\s*fdisk/, // disk partitioning
  /^\s*shutdown/, // system shutdown
  /^\s*reboot/, // system reboot
  /^\s*su\b/, // switch user
  /^\s*sudo\b/, // privilege escalation
];

/**
 * Commands that accept interactive prompts: transform them by injecting
 * non-interactive flags before execution.
 * Each entry: { pattern, transform(rawCommand) → safeCommand }
 */
const INTERACTIVE_TRANSFORMS = [
  {
    // npm install / npm i  → add --yes to skip any prompts
    pattern: /^\s*npm\s+(install|i)(\s|$)/,
    transform: (cmd) => cmd.replace(/^\s*npm\s+(install|i)/, 'npm install --yes'),
  },
  {
    // npm init → force non-interactive
    pattern: /^\s*npm\s+init(\s|$)/,
    transform: (cmd) => cmd.replace(/^\s*npm\s+init/, 'npm init --yes'),
  },
  {
    // npx create-* → add --yes
    pattern: /^\s*npx\s+create-/,
    transform: (cmd) => {
      if (!/ --yes| -y /.test(cmd)) return cmd + ' --yes';
      return cmd;
    },
  },
  {
    // apt install → add -y
    pattern: /^\s*apt\s+(install|upgrade|update)/,
    transform: (cmd) => {
      if (!/ -y /.test(cmd)) return cmd.replace(/apt\s+(install|upgrade|update)/, 'apt -y $1');
      return cmd;
    },
  },
  {
    // pip install → already non-interactive, but add --quiet
    pattern: /^\s*pip\s+install/,
    transform: (cmd) => {
      if (!/ -q | --quiet /.test(cmd)) return cmd + ' --quiet';
      return cmd;
    },
  },
];

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Returns true if the command matches any blocked pattern.
 * @param {string} command
 * @returns {boolean}
 */
const isBlocked = (command) => BLOCKED_COMMANDS.some((pattern) => pattern.test(command));

/**
 * Applies non-interactive transforms to commands that would otherwise stall.
 * @param {string} command
 * @returns {string} - The (possibly rewritten) safe command.
 */
const applySafeTransforms = (command) => {
  for (const { pattern, transform } of INTERACTIVE_TRANSFORMS) {
    if (pattern.test(command)) {
      return transform(command);
    }
  }
  return command;
};

/**
 * Validates that the resolved project path is a strict child of WORKSPACE_PATH.
 * Prevents path traversal attacks (e.g. rootPath containing "../../etc").
 * @param {string} projectRootPath - Absolute path from the DB record.
 * @returns {{ safe: boolean, resolvedProjectPath: string, resolvedWorkspace: string }}
 */
const validateProjectPath = (projectRootPath) => {
  const resolvedProjectPath = path.resolve(projectRootPath);
  const resolvedWorkspace = path.resolve(process.env.WORKSPACE_PATH);

  // Must be a strict child — not equal to workspace root itself
  const safe =
    resolvedProjectPath.startsWith(resolvedWorkspace + path.sep) ||
    resolvedProjectPath === resolvedWorkspace;

  return { safe, resolvedProjectPath, resolvedWorkspace };
};

// ─── Core Execution Function ──────────────────────────────────────────────────

/**
 * Executes a shell command scoped strictly to a project's directory.
 *
 * @param {string} projectId     - MongoDB ObjectId of the project.
 * @param {string} rawCommand    - The raw command string from the client.
 * @param {object} [options]
 * @param {number} [options.timeoutMs]       - Override the default 5-minute timeout.
 * @param {Function} [options.onStdout]      - Streaming stdout callback(chunk: string).
 * @param {Function} [options.onStderr]      - Streaming stderr callback(chunk: string).
 *
 * @returns {Promise<{
 *   success: boolean,
 *   exitCode: number,
 *   stdout: string,
 *   stderr: string,
 *   command: string,
 *   projectPath: string,
 *   timedOut: boolean,
 * }>}
 */
const executeCommand = async (projectId, rawCommand, options = {}) => {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, onStdout = null, onStderr = null } = options;

  // ── 1. Load project from MongoDB ──────────────────────────────────────────
  const project = await Project.findById(projectId);
  if (!project) {
    throw new Error(`Project not found: ${projectId}`);
  }

  // ── 2. Path traversal check ───────────────────────────────────────────────
  const { safe, resolvedProjectPath } = validateProjectPath(project.rootPath);
  if (!safe) {
    throw new Error(
      `Security violation: project path "${project.rootPath}" is outside WORKSPACE_PATH.`
    );
  }

  // ── 3. Block destructive commands ─────────────────────────────────────────
  if (isBlocked(rawCommand)) {
    throw new Error(`Command blocked for security: "${rawCommand}"`);
  }

  // ── 4. Apply non-interactive transforms ───────────────────────────────────
  const safeCommand = applySafeTransforms(rawCommand.trim());

  // ── 5. Spawn the process ──────────────────────────────────────────────────
  return new Promise((resolve) => {
    const stdoutChunks = [];
    const stderrChunks = [];
    let timedOut = false;

    const child = spawn('sh', ['-c', safeCommand], {
      cwd: resolvedProjectPath,
      env: {
        ...process.env,
        // Force non-interactive mode for all child processes
        CI: 'true',
        DEBIAN_FRONTEND: 'noninteractive',
        // Scope PATH to Termux standard locations
        PATH: process.env.PATH || '/data/data/com.termux/files/usr/bin:/usr/bin:/bin',
      },
      // Do NOT inherit stdio — capture everything
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    // ── stdout handler ──────────────────────────────────────────────────────
    child.stdout.on('data', (chunk) => {
      const text = chunk.toString('utf-8');
      stdoutChunks.push(text);
      if (typeof onStdout === 'function') onStdout(text);
    });

    // ── stderr handler ──────────────────────────────────────────────────────
    child.stderr.on('data', (chunk) => {
      const text = chunk.toString('utf-8');
      stderrChunks.push(text);
      if (typeof onStderr === 'function') onStderr(text);
    });

    // ── timeout guard ───────────────────────────────────────────────────────
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      // Give the process 3s to handle SIGTERM before forcing SIGKILL
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL');
      }, 3000);
    }, timeoutMs);

    // ── process exit ────────────────────────────────────────────────────────
    child.on('close', (exitCode) => {
      clearTimeout(timer);

      const result = {
        success: exitCode === 0 && !timedOut,
        exitCode: timedOut ? -1 : exitCode ?? -1,
        stdout: stdoutChunks.join(''),
        stderr: stderrChunks.join(''),
        command: safeCommand,
        projectPath: resolvedProjectPath,
        timedOut,
      };

      resolve(result);
    });

    // ── spawn error (binary not found etc.) ────────────────────────────────
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({
        success: false,
        exitCode: -1,
        stdout: '',
        stderr: err.message,
        command: safeCommand,
        projectPath: resolvedProjectPath,
        timedOut: false,
      });
    });
  });
};

/**
 * Streams a command's output in real-time via Server-Sent Events (SSE).
 * The caller is responsible for setting the correct SSE headers before calling.
 *
 * @param {string}   projectId  - MongoDB ObjectId of the project.
 * @param {string}   rawCommand - The raw command string from the client.
 * @param {object}   res        - Express response object (with SSE headers set).
 * @param {number}   [timeoutMs]
 */
const streamCommand = async (projectId, rawCommand, res, timeoutMs = DEFAULT_TIMEOUT_MS) => {
  const sendEvent = (type, payload) => {
    res.write(`data: ${JSON.stringify({ type, ...payload })}\n\n`);
  };

  try {
    await executeCommand(projectId, rawCommand, {
      timeoutMs,
      onStdout: (chunk) => sendEvent('stdout', { chunk }),
      onStderr: (chunk) => sendEvent('stderr', { chunk }),
    }).then((result) => {
      sendEvent('exit', {
        exitCode: result.exitCode,
        success: result.success,
        timedOut: result.timedOut,
        command: result.command,
        projectPath: result.projectPath,
      });
      res.end();
    });
  } catch (err) {
    sendEvent('error', { message: err.message });
    res.end();
  }
};

module.exports = {
  executeCommand,
  streamCommand,
  validateProjectPath,
  isBlocked,
  applySafeTransforms,
};
