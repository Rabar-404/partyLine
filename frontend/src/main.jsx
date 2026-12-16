import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import shell from './app-shell.html?raw';
import './style.css';

function App() {
  useEffect(() => {
    import('./legacy-controller.js');
  }, []);

  return <div dangerouslySetInnerHTML={{ __html: shell }} />;
}

createRoot(document.getElementById('root')).render(<App />);
