import { createRoot } from 'react-dom/client';
import '@fontsource-variable/inter';
import '@fontsource-variable/bricolage-grotesque';
import '@fontsource/caveat/500.css';
import '@fontsource/caveat/700.css';
import './styles.css';
import App from './App.jsx';

createRoot(document.getElementById('root')).render(<App />);
if ('serviceWorker' in navigator && !location.hostname.startsWith('appassets')) navigator.serviceWorker.register('sw.js').catch(() => {});
