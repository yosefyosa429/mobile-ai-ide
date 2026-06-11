import React, { useRef } from 'react';
import { useIde } from '../context/IdeContext';
import { FiMessageSquare, FiCode, FiFolder } from 'react-icons/fi';
import ChatTab from './ChatTab';
import EditorTab from './EditorTab';
import FilesTab from './FilesTab';

export default function Layout() {
  const { activeTab, setActiveTab, activeProject } = useIde();
  const touchStartX = useRef(0);
  const touchEndX = useRef(0);
  const minSwipeDistance = 60; // Minimum sliding distance in pixels

  const handleTouchStart = (e) => {
    touchStartX.current = e.touches[0].clientX;
  };

  const handleTouchMove = (e) => {
    touchEndX.current = e.touches[0].clientX;
  };

  const handleTouchEnd = () => {
    const distance = touchStartX.current - touchEndX.current;
    const isLeftSwipe = distance > minSwipeDistance;
    const isRightSwipe = distance < -minSwipeDistance;

    if (isLeftSwipe && activeTab < 2) {
      setActiveTab(activeTab + 1);
    } else if (isRightSwipe && activeTab > 0) {
      setActiveTab(activeTab - 1);
    }
  };

  return (
    <div 
      className="w-full h-[calc(100dvh)] flex flex-col bg-slate-900 text-slate-100 select-none overflow-hidden"
      onTouchStart={handleTouchStart}
      onTouchMove={handleTouchMove}
      onTouchEnd={handleTouchEnd}
    >
      {/* Target Status Header */}
      <header className="h-12 border-b border-slate-800 flex items-center justify-between px-4 bg-slate-950 flex-shrink-0">
        <div className="flex items-center space-x-2">
          <div className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse"></div>
          <span className="text-xs font-mono tracking-wider font-semibold uppercase text-slate-400">
            pkg // {activeProject}
          </span>
        </div>
        <div className="text-xs font-mono text-emerald-400 font-bold bg-emerald-950/50 px-2 py-0.5 rounded border border-emerald-800/40">
          localhost:5173
        </div>
      </header>

      {/* Main Viewport Content - Prevents scrolling content from bubbling out */}
      <main className="flex-1 overflow-hidden relative bg-slate-900">
        <div className={`w-full h-full ${activeTab === 0 ? 'block' : 'hidden'}`}>
          <ChatTab />
        </div>
        <div className={`w-full h-full ${activeTab === 1 ? 'block' : 'hidden'}`}>
          <EditorTab />
        </div>
        <div className={`w-full h-full ${activeTab === 2 ? 'block' : 'hidden'}`}>
          <FilesTab />
        </div>
      </main>

      {/* Bottom Navigation Navigation Bar - 48x48px Minimum Tap Box Enforced */}
      <nav className="h-16 border-t border-slate-800 bg-slate-950 flex items-center justify-around px-2 flex-shrink-0 pb-safe">
        <button
          onClick={() => setActiveTab(0)}
          className={`flex flex-col items-center justify-center min-w-[48px] min-h-[48px] w-20 rounded-xl transition-all ${
            activeTab === 0 
              ? 'text-sky-400 bg-sky-950/40 border border-sky-800/30' 
              : 'text-slate-400 active:bg-slate-800/60'
          }`}
        >
          <FiMessageSquare className="text-xl" />
          <span className="text-[10px] font-medium mt-1">Chat</span>
        </button>

        <button
          onClick={() => setActiveTab(1)}
          className={`flex flex-col items-center justify-center min-w-[48px] min-h-[48px] w-20 rounded-xl transition-all ${
            activeTab === 1 
              ? 'text-emerald-400 bg-emerald-950/40 border border-emerald-800/30' 
              : 'text-slate-400 active:bg-slate-800/60'
          }`}
        >
          <FiCode className="text-xl" />
          <span className="text-[10px] font-medium mt-1">Editor</span>
        </button>

        <button
          onClick={() => setActiveTab(2)}
          className={`flex flex-col items-center justify-center min-w-[48px] min-h-[48px] w-20 rounded-xl transition-all ${
            activeTab === 2 
              ? 'text-amber-400 bg-amber-950/40 border border-amber-800/30' 
              : 'text-slate-400 active:bg-slate-800/60'
          }`}
        >
          <FiFolder className="text-xl" />
          <span className="text-[10px] font-medium mt-1">Files</span>
        </button>
      </nav>
    </div>
  );
}
