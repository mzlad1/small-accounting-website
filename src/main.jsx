import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { registerSW } from 'virtual:pwa-register'
import './index.css'
// All page styles load globally, in the pre-code-splitting order. Pages
// share bare class recipes across CSS files, so the cascade must never
// depend on which route chunk happens to load first (symptom: a page
// opened directly renders unstyled bits). JS stays code-split per route.
import './pages/Login.css'
import './pages/ResetPassword.css'
import './pages/Dashboard.css'
import './pages/Customers.css'
import './pages/CustomerAccount.css'
import './pages/OrderDetails.css'
import './pages/Orders.css'
import './pages/Payments.css'
import './pages/Checks.css'
import './pages/PersonalChecks.css'
import './pages/Statements.css'
import './pages/Suppliers.css'
import './pages/SupplierDetails.css'
import './pages/SupplierPayments.css'
import './pages/Reports.css'
import './pages/Receipts.css'
import './pages/Backup.css'
import './pages/Documents.css'
// react-calendar's library defaults must load BEFORE Calendar.css so the
// page's overrides win (the lazy chunk's own import dedupes to this one)
import 'react-calendar/dist/Calendar.css'
import './pages/Calendar.css'
import './pages/Tasks.css'
import './pages/Apartments.css'
import './pages/ApartmentDetails.css'
import './pages/ApartmentGallery.css'
import './pages/Lands.css'
import './pages/LandDetails.css'
import './pages/LandGallery.css'
import App from './App.jsx'

// PWA: precache the app shell + pick up new deploys.
//
// The browser only looks for a new service worker when the page loads, so
// an INSTALLED app left open for days keeps running the build it started
// with. That has already cost real time: a fix was shipped, verified live,
// and still reported as broken, because the window had been open since
// before it. So check again on a timer and whenever the window regains
// focus — both are cheap, and the check is a conditional request.
//
// When a new version does arrive we do NOT reload underneath whoever is
// using it: `onNeedReload` replaces the automatic reload with a bar they
// press when they are ready. Reloading mid-entry would discard a half
// filled cheque series or receipt.
const UPDATE_CHECK_MS = 30 * 60 * 1000

registerSW({
  immediate: true,
  onRegisteredSW(_swUrl, registration) {
    if (!registration) return
    const check = () => registration.update().catch(() => {})
    setInterval(check, UPDATE_CHECK_MS)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check()
    })
  },
  onNeedReload() {
    showUpdateBar()
  },
})

function showUpdateBar() {
  if (document.getElementById('app-update-bar')) return
  const bar = document.createElement('div')
  bar.id = 'app-update-bar'
  bar.dir = 'rtl'
  bar.innerHTML =
    '<span>يتوفر إصدار جديد من البرنامج.</span>' +
    '<button type="button">تحديث الآن</button>'
  bar.querySelector('button').addEventListener('click', () => {
    window.location.reload()
  })
  document.body.appendChild(bar)
}

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
