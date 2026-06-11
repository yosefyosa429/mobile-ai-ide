import React, { createContext, useState, useContext } from 'react';

const IdeContext = createContext();

export const IdeProvider = ({ children }) => {
  const [projects, setProjects] = useState(['mobile-ai-ide', 'termux-backend', 'sandbox-app']);
  const [activeProject, setActiveProject] = useState('mobile-ai-ide');
  const [activeTab, setActiveTab] = useState(1); // 0: Chat, 1: Editor, 2: Files
  
  const [activeFile, setActiveFile] = useState({
    path: 'src/components/Layout.jsx',
    content: `// Dynamic Layout Container Loaded\nexport default function Layout() {\n  console.log("Termux Environment Operational");\n}`
  });

  const [chatHistory, setChatHistory] = useState([
    { sender: 'ai', text: 'Welcome back to your Termux Node Workspace. How can I assist your coding session?' },
    { sender: 'user', text: 'Help me set up a responsive UI container that overrides mobile layout shifts.' }
  ]);

  const updateFileContent = (newContent) => {
    setActiveFile(prev => ({ ...prev, content: newContent }));
  };

  const appendChatMessage = (text, sender = 'user') => {
    setChatHistory(prev => [...prev, { sender, text }]);
  };

  return (
    <IdeContext.Provider value={{
      projects,
      setProjects,
      activeProject,
      setActiveProject,
      activeTab,
      setActiveTab,
      activeFile,
      setActiveFile,
      chatHistory,
      appendChatMessage,
      updateFileContent
    }}>
      {children}
    </IdeContext.Provider>
  );
};

export const useIde = () => {
  const context = useContext(IdeContext);
  if (!context) throw new Error('useIde must be used inside an IdeProvider');
  return context;
};
