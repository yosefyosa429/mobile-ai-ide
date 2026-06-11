import React, { useState, useRef, useEffect } from 'react';
import { useIde } from '../context/IdeContext';
import { FiSend } from 'react-icons/fi';

export default function ChatTab() {
  const { chatHistory, appendChatMessage } = useIde();
  const [input, setInput] = useState('');
  const scrollRef = useRef(null);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [chatHistory]);

  const handleSend = (e) => {
    e.preventDefault();
    if (!input.trim()) return;
    appendChatMessage(input, 'user');
    setInput('');
    
    // Simulate Local Termux Ollama/AI response context echo
    setTimeout(() => {
      appendChatMessage("System updated. File buffer parsed and cross-referenced with your request.", "ai");
    }, 1000);
  };

  return (
    <div className="flex flex-col h-full bg-slate-900">
      {/* Scrollable Context Stream */}
      <div ref={scrollRef} className="flex-1 overflow-y-auto p-4 space-y-4 pb-6">
        {chatHistory.map((msg, index) => (
          <div key={index} className={`flex ${msg.sender === 'user' ? 'justify-end' : 'justify-start'}`}>
            <div className={`max-w-[85%] rounded-2xl px-4 py-3 text-sm leading-relaxed font-sans ${
              msg.sender === 'user'
                ? 'bg-sky-600 text-white rounded-br-none shadow-md'
                : 'bg-slate-800 text-slate-100 rounded-bl-none border border-slate-700/50'
            }`}>
              <span className="block text-[10px] uppercase tracking-wider font-mono opacity-50 mb-1">
                {msg.sender === 'user' ? 'You' : 'Local LLM'}
              </span>
              <p className="whitespace-pre-wrap select-text">{msg.text}</p>
            </div>
          </div>
        ))}
      </div>

      {/* Static Input Dock - Always pinned above keyboard */}
      <form onSubmit={handleSend} className="p-3 bg-slate-950 border-t border-slate-800 flex items-center space-x-2">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask LLM or command code transformations..."
          className="flex-1 h-12 px-4 rounded-xl bg-slate-900 border border-slate-700 focus:outline-none focus:border-sky-500 text-sm text-slate-100"
        />
        <button
          type="submit"
          className="min-w-[48px] min-h-[48px] flex items-center justify-center rounded-xl bg-sky-600 text-white active:bg-sky-700 transition-all"
        >
          <FiSend className="text-lg" />
        </button>
      </form>
    </div>
  );
}
