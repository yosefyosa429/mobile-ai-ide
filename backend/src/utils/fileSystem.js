const fs = require('fs').promises;
const path = require('path');

// Directories to skip during recursive scanning to avoid bloat
const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '.expo',
  'dist',
  'build',
  '.next',
  '__pycache__',
  '.cache',
  'venv',
  '.venv',
]);

/**
 * Recursively scans a directory and returns a nested JSON file tree.
 * @param {string} targetPath - Absolute path of the directory to scan.
 * @returns {Promise<Object>} - Nested file tree object.
 */
const scanDirectory = async (targetPath) => {
  const absolutePath = path.resolve(targetPath);

  let stat;
  try {
    stat = await fs.stat(absolutePath);
  } catch (err) {
    throw new Error(`Path does not exist or is inaccessible: ${absolutePath}`);
  }

  if (!stat.isDirectory()) {
    throw new Error(`Target path is not a directory: ${absolutePath}`);
  }

  const buildTree = async (dirPath) => {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    const children = [];

    for (const entry of entries) {
      const entryPath = path.join(dirPath, entry.name);

      if (entry.isDirectory()) {
        if (IGNORED_DIRS.has(entry.name)) continue;

        const subtree = await buildTree(entryPath);
        children.push({
          name: entry.name,
          path: entryPath,
          type: 'directory',
          children: subtree,
        });
      } else if (entry.isFile()) {
        children.push({
          name: entry.name,
          path: entryPath,
          type: 'file',
        });
      }
    }

    // Directories first, then files, both sorted alphabetically
    children.sort((a, b) => {
      if (a.type !== b.type) return a.type === 'directory' ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    return children;
  };

  const children = await buildTree(absolutePath);

  return {
    name: path.basename(absolutePath),
    path: absolutePath,
    type: 'directory',
    children,
  };
};

/**
 * Reads the raw text content of a file.
 * @param {string} filePath - Absolute path to the file.
 * @returns {Promise<string>} - File content as a UTF-8 string.
 */
const readFileContent = async (filePath) => {
  const absolutePath = path.resolve(filePath);

  let stat;
  try {
    stat = await fs.stat(absolutePath);
  } catch (err) {
    throw new Error(`File does not exist: ${absolutePath}`);
  }

  if (!stat.isFile()) {
    throw new Error(`Target path is not a file: ${absolutePath}`);
  }

  const MAX_FILE_SIZE_BYTES = 5 * 1024 * 1024; // 5MB guard
  if (stat.size > MAX_FILE_SIZE_BYTES) {
    throw new Error(
      `File is too large to read (${(stat.size / 1024 / 1024).toFixed(2)} MB). Max allowed: 5 MB.`
    );
  }

  const content = await fs.readFile(absolutePath, 'utf-8');
  return content;
};

/**
 * Writes or replaces content in a file. Creates the file (and any
 * missing parent directories) if it does not already exist.
 * @param {string} filePath - Absolute path to the target file.
 * @param {string} content  - Text content to write.
 * @returns {Promise<void>}
 */
const writeFileContent = async (filePath, content) => {
  const absolutePath = path.resolve(filePath);
  const dir = path.dirname(absolutePath);

  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(absolutePath, content, 'utf-8');
};

/**
 * Creates a directory (and all necessary parent directories).
 * @param {string} dirPath - Absolute path of the directory to create.
 * @returns {Promise<void>}
 */
const createDirectory = async (dirPath) => {
  const absolutePath = path.resolve(dirPath);
  await fs.mkdir(absolutePath, { recursive: true });
};

module.exports = {
  scanDirectory,
  readFileContent,
  writeFileContent,
  createDirectory,
};
