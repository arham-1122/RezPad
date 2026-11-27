import './assets/main.css'

import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import App from './App'
import { RegionOverlayApp } from './components/RegionOverlayApp'

const isRegionOverlay = window.location.hash === '#region-overlay'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {isRegionOverlay ? <RegionOverlayApp /> : <App />}
  </StrictMode>
)
