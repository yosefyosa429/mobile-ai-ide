import React, { useState, useEffect } from 'react';
import { useIde } from '../context/IdeContext';
import { FiFolder, FiFile, FiChevronDown, FiChevronRight, FiRefreshCw } from 'react-icons/fi';

export default function FilesTab() {
  const { setActiveFile, setActiveTab, activeProject } = useIde();
  const [fileTree, setFileTree] = useState([]);
  const [expandedNodes, setExpandedNodes] = useState({});
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);

  // Fallback default path for local Termux environment
  const basePath = `../projects/${activeProject}`;

  const fetchDirectory = async (targetPath) => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch(`http://localhost:5000/api/files/browse?path=${encodeURIComponent(targetPath)}`);
      if (!response.ok) throw new Error('Failed to retrieve Termux node directory metadata.');
      const data = await response.json();
      return data;
    } catch (err) {
      setError(err.message);
      return [];
    } finally {
      setIsLoading(false);
    }
  };

  // Run root scan on mounting initialization
  useEffect(() => {
    async function loadRoot() {
      const data = await fetchDirectory(basePath);
      setFileTree(data);
    }
    loadRoot();
  }, [activeProject]);

  const toggleFolder = async (nodePath) => {
    const isExpanded = !!expandedNodes[nodePath];
    
    if (!isExpanded) {
      // Lazy-load folder content from Termux workspace filesystem
      const subDirData = await fetchDirectory(nodePath);
      
      setFileTree((prevTree) => updateNestedNode(prevTree, nodePath, subDirData));
      setExpandedNodes((prev) => ({ ...prev, [nodePath]: true }));
    } else {
      setExpandedNodes((prev) => ({ ...prev, [nodePath]: false }));
    }
  };

  // Helper function to dynamically insert children arrays into deeply nested objects
  const updateNestedNode = (nodes, targetPath, children) => {
    return nodes.map((node) => {
      if (node.path === targetPath) {
        return { ...node, children };
      } else if (node.children) {
        return { ...node, children: updateNestedNode(node.children, targetPath, children) };
      }
      return node;
    });
  };

  const handleFileSelect = (fileNode) => {
    setActiveFile({
      path: fileNode.path,
      name: fileNode.name,
      content: '' // Loaded asynchronously inside EditorTab to guarantee simple lifecycles
    });
    setActiveTab(1); // Force shift index view viewport context over to EditorTab
  };

  // Recursive layout renderer accommodating mobile touch-target footprints
  const renderTree = (nodes) => {
    return (
      <ul className="space-y-1 pl-2">
        {nodes.map((node) => {
          const isFolder = node.type === 'directory';
          const isExpanded = !!expandedNodes[node.path];

          return (
            <li key={node.path} className="select-none">
              {isFolder ? (
                <div>
                  <button
                    onClick={() => toggleFolder(node.path)}
                    className="w-full flex items-center space-x-3 text-slate-300 rounded-xl hover:bg-slate-800/40 active:bg-slate-800 px-2 min-h-[48px] text-left transition-colors"
                  >
                    <span className="text-slate-500">
                      {isExpanded ? <FiChevronDown size={18} /> : <FiChevronRight size={18} />}
                    </span>
                    <FiFolder className="text-amber-400 flex-shrink-0" size={20} />
                    <span className="text-sm font-medium truncate">{node.name}</span>
                  </button>
                  
                  {isExpanded && node.children && (
                    <div className="pl-4 ml-3 border-l border-slate-800 mt-0.5">
                      {renderTree(node.children)}
                    </div>
                  )}
                </div>
              ) : (
                <button
                  onClick={() => handleFileSelect(node)}
                  className="w-full flex items-center space-x-3 text-slate-400 rounded-xl hover:bg-slate-800/40 active:bg-slate-800 px-2 min-h-[48px] text-left transition-colors pl-8"
                >
                  <FiFile className="text-sky-400 flex-shrink-0" size={18} />
                  <span className="text-sm truncate">{node.name}</span>
                </button>
              )}
            </li>
          );
        })}
      </ul>
    );
  };

  return (
    <div className="h-full bg-slate-900 flex flex-col">
      <div className="h-12 border-b border-slate-800 px-4 flex items-center justify-between bg-slate-950 flex-shrink-0">
        <span className="text-xs font-mono font-bold uppercase tracking-wider text-slate-400">
          File Tree Directory
        </span>
        <button
          onClick={async () => setFileTree(await fetchDirectory(basePath))}
          className="min-w-[48px] min-h-[48px] flex items-center justify-center text-slate-400 active:text-emerald-400"
        >
          <FiRefreshCw className={isLoading ? "animate-spin" : ""} size={16} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-2 pb-10">
        {error && (
          <div className="m-2 p-3 bg-rose-950/40 border border-rose-800/50 rounded-xl text-xs font-mono text-rose-300">
            Error: {error}
          </div>
        )}
        {fileTree.length === 0 && !isLoading ? (
          <div className="text-center text-xs font-mono text-slate-500 pt-8">
            Workspace folder is empty or unreachable.
          </div>
        ) : (
          renderTree(fileTree)
        )}
      </div>
    </div>
  );
}
