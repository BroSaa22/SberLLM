import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/manrope';
import 'leaflet/dist/leaflet.css';
import './style.css';
import App, { readWorkspace } from './App.jsx';

const root = createRoot(document.getElementById('root'));
readWorkspace().then((initialWorkspace) => root.render(<StrictMode><App initialWorkspace={initialWorkspace} /></StrictMode>));
