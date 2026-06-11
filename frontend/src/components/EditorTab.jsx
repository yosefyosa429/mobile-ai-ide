import React, { useEffect, useRef, useState } from 'react';
import { useIde } from '../context/IdeContext';
import { CodeJar } from 'codejar';
import Prism from 'prismjs';

// Load raw Prism styles and syntaxes out-of-the-box
import 'prismjs/components/prism-javascript';
import 'prismjs/components/prism-css';
import 'prismjs/components/prism-markup'; // HTML
import 'prismjs/components/prism-json';

export default function EditorTab() {
  const { activeFile, updateFileContent } = useIde();
  const editorRef = useRef(null);
  const jarRef = useRef(null);
  const [saveStatus, setSaveStatus] = useState('Synced');
  const [isFetching, setIsFetching] = useState(false);

  // Highlight wrapper mapped explicitly into CodeJar parameters
  const highlightCode = (editor) => {
    const text = editor.textContent;
    // Basic dynamic extension parser for Prism token mapping
    const fileExtension = activeFile.path ? activeFile.path.split('.').pop() : 'js';
    let lang = 'javascript';
    if (fileExtension === 'html' || fileExtension === 'htm') lang = 'markup';
    if (fileExtension === 'css') lang = 'css';
    if (fileExtension === 'json') lang = 'json';

    const grammar = Prism.languages[lang] || Prism.languages.javascript;
    editor.innerHTML = Prism.highlight(text, grammar, lang);
  };

  // Lifecycle 1: Pull live code stream anytime activeFile state modifications occur
  useEffect(() => {
    if (!activeFile.path) return;

    async function loadFileContent() {
      setIsFetching(true);
      setSaveStatus('Loading...');
      try {
        const response = await fetch('http://localhost:5000/api/files/read', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filePath: activeFile.path })
        });
        if (!response.ok) throw new Error('Failed to read file asset.');
        const data = await response.json();
        
        updateFileContent(data.content);
        if (jarRef.current) {
          jarRef.current.updateCode(data.content);
        }
        setSaveStatus('Synced');
      } catch (err) {
        setSaveStatus('Error Loading');
        if (jarRef.current) jarRef.current.updateCode(`// Error processing asset: ${err.message}`);
      } finally {
        setIsFetching(false);
      }
    }

    loadFileContent();
  }, [activeFile.path]);

  // Lifecycle 2: Bind CodeJar Engine Instance directly to the node element container
  useEffect(() => {
    if (!editorRef.current) return;

    jarRef.current = CodeJar(editorRef.current, highlightCode, {
      tab: '  ',
      history: true
    });

    // Handle typing mutations directly via listener callback mappings
    const handleUpdate = (code) => {
      setSaveStatus('Modified');
      updateFileContent(code);
    };

    jarRef.current.onUpdate(handleUpdate);

    return () => {
      if (jarRef.current) {
        jarRef.current.destroy();
      }
    };
  }, [activeFile.path]);

  // Lifecycle 3: Enforce Throttled/Debounced Local File Saving Sync Pipeline
  useEffect(() => {
    if (saveStatus !== 'Modified' || !activeFile.path || isFetching) return;

    const delayDebounceFn = setTimeout(async () => {
      setSaveStatus('Saving...');
      try {
        const response = await fetch('http://localhost:5000/api/files/write', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            filePath: activeFile.path,
            content: activeFile.content
          })
        });

        if (!response.ok) throw new Error('Disk synchronizer failure write callback error.');
        setSaveStatus('Synced');
      } catch (err) {
        console.error(err);
        setSaveStatus('Save Failed');
      }
    }, 1500); // Strict 1.5-second debounce window to protect mobile storage

    return () => clearTimeout(delayDebounceFn);
  }, [activeFile.content, saveStatus]);

  return (
    <div className="flex flex-col h-full bg-slate-950 font-mono">
      {/* Target Status Indicator Header Panel */}
      <div className="h-10 bg-slate-900 border-b border-slate-800 px-4 flex items-center justify-between flex-shrink-0">
        <span className="text-xs text-emerald-400 truncate max-w-[65%]">
          {activeFile.path ? activeFile.name : 'No Asset Buffer Selected'}
        </span>
        <div className={`text-[10px] uppercase font-bold px-2 py-0.5 rounded border tracking-wider transition-colors ${
          saveStatus === 'Synced' ? 'bg-emerald-950/40 border-emerald-800 text-emerald-400' :
          saveStatus === 'Saving...' || saveStatus === 'Loading...' ? 'bg-sky-950/40 border-sky-800 text-sky-400' :
          saveStatus === 'Modified' ? 'bg-amber-950/40 border-amber-800 text-amber-400' :
          'bg-rose-950/40 border-rose-800 text-rose-400'
        }`}>
          {saveStatus}
        </div>
      </div>

      {/* Editor Touch Container - Enforces Touch Scroll Isolation Law */}
      <div 
        className="flex-1 overflow-y-auto overscroll-y-contain p-3 relative"
        style={{ WebkitOverflowScrolling: 'touch' }}
      >
        <pre className="m-0 p-0 min-h-full w-full">
          <code
            ref={editorRef}
            className="w-full min-h-full block focus:outline-none text-sm leading-relaxed whitespace-pre select-text text-slate-300 font-mono"
            style={{
              tabSize: 2,
              fontFamily: '"JetBrains Mono", "Fira Code", monospace'
            }}
          />
        </pre>
      </div>
    </div>
  );
}
