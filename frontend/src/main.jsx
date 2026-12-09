import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import '@fontsource-variable/outfit';   // FONT_OUTFIT_V1: font ide uz aplikaciju (bez CDN-a, radi i bez interneta)
import './index.css';
import './i18n';   // I18N_V1: prevod interfejsa (mora pre App)

ReactDOM.createRoot(document.getElementById('root')).render(
  <BrowserRouter>
    <App />
  </BrowserRouter>
);
