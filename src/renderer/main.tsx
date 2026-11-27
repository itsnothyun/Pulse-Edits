import './components/clip-editor.css'
import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
import { isMac } from './lib/utils'
import './globals.css'

// macOS windows have native vibrancy; the backdrop turns translucent over it.
if (isMac) document.documentElement.classList.add('vibrant')
// macOS 26+: real Liquid Glass sits behind the page instead (main/native-glass.ts).
if (window.bridgeclip?.glass?.native) document.documentElement.classList.add('glass-native')

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
