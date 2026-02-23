import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import { ActivityProvider } from './context/ActivityContext';
import { AuthzProvider } from './context/AuthzContext';
import { SmartWakeProvider } from './context/SmartWakeContext';
import '../reset.css';
import '../tokens.css';
import '../globals.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <AuthzProvider>
        <SmartWakeProvider>
          <ActivityProvider>
            <App />
          </ActivityProvider>
        </SmartWakeProvider>
      </AuthzProvider>
    </BrowserRouter>
  </StrictMode>,
);
