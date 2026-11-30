import { createApp } from 'vue'
import router from './router'
import App from './App.vue'

import './styles/tokens.css'
import './styles/globals.css'
import './styles/animations.css'
import './styles/gradients.css'

createApp(App).use(router).mount('#app')
