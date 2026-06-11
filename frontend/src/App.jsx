import React from 'react';
import { IdeProvider } from './context/IdeContext';
import Layout from './components/Layout';

export default function App() {
  return (
    <IdeProvider>
      <Layout />
    </IdeProvider>
  );
}
