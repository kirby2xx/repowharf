import '@fontsource-variable/instrument-sans/index.css'
import '@fontsource-variable/jetbrains-mono/index.css'
import './styles.css'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { boot } from './store'

void boot().then(() => createRoot(document.getElementById('root')!).render(<App />))
