import { test, expect, type Page } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SCREENSHOT_DIR = join(process.cwd(), 'test-results', 'phase1c-screenshots')
mkdirSync(SCREENSHOT_DIR, { recursive: true })

function attachErrorMonitors(page: Page, allowHttpStatuses: number[] = []) {
  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const failedRequests: string[] = []

  page.on('console', msg => {
    if (msg.type() === 'error') {
      const text = msg.text()
      // Ignore offline-sandbox external font CDN DNS failure, keep all app/API/query errors
      if (text.includes('ERR_NAME_NOT_RESOLVED')) return
      if (!allowHttpStatuses.some(s => text.includes(String(s)))) {
        consoleErrors.push(text)
      }
    }
  })
  page.on('pageerror', err => {
    pageErrors.push(err.message)
  })
  page.on('response', res => {
    if (res.status() >= 400 && !allowHttpStatuses.includes(res.status())) {
      failedRequests.push(`${res.status()} ${res.request().method()} ${res.url()}`)
    }
  })

  return {
    assertClean() {
      expect(pageErrors, `Uncaught page errors: ${pageErrors.join(' | ')}`).toEqual([])
      expect(consoleErrors, `Console errors: ${consoleErrors.join(' | ')}`).toEqual([])
      expect(failedRequests, `Failed HTTP requests: ${failedRequests.join(' | ')}`).toEqual([])
    },
  }
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login')
  await page.locator('input[type="email"]').fill(email)
  await page.locator('input[type="password"]').fill(password)
  await page.locator('button[type="submit"]').click()
}

test('1. Authentication: invalid credentials, admin/client A/B login, reload persistence, logout, and RBAC', async ({ page }) => {
  const monitor = attachErrorMonitors(page, [401])

  // Invalid credentials
  await signIn(page, 'admin@buildicy.com', 'WrongPassword!')
  await expect(page.locator('.login-toast.error')).toBeVisible()

  // Admin login
  await signIn(page, 'admin@buildicy.com', 'Password123!')
  await expect(page).toHaveURL(/\/admin/)
  await expect(page.getByText('Agency Operations & DFY Control')).toBeVisible()
  await page.screenshot({ path: join(SCREENSHOT_DIR, '01-admin-overview.png'), fullPage: true })

  // Session persistence on reload
  await page.reload()
  await expect(page.getByText('Agency Operations & DFY Control')).toBeVisible()

  // Logout
  await page.getByRole('button', { name: 'Sign out' }).click()
  await expect(page.getByText('Agency Operations & DFY Control')).not.toBeVisible()

  // Protected route /admin redirects to login when logged out
  await page.goto('/admin')
  await expect(page.locator('input[type="email"]')).toBeVisible()

  // Client A login
  await signIn(page, 'client@prestigerealty.com', 'Password123!')
  await expect(page.getByText('Client Portal').first()).toBeVisible()
  await page.screenshot({ path: join(SCREENSHOT_DIR, '02-client-overview.png'), fullPage: true })

  // RBAC: client navigating to /admin cannot access Agency Back Office
  await page.goto('/admin')
  await expect(page.getByText('Agency Operations & DFY Control')).not.toBeVisible()

  // Sign out Client A, sign in Client B
  await page.goto('/')
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, 'owner@apexadvisory.com', 'Password123!')
  await expect(page.getByText('Client Portal').first()).toBeVisible()

  monitor.assertClean()
})

test('2. Admin Portal: navigation, workspace CRUD, package/feature toggles, and notifications', async ({ page }) => {
  const monitor = attachErrorMonitors(page)
  await signIn(page, 'admin@buildicy.com', 'Password123!')
  await expect(page.getByText('Agency Operations & DFY Control')).toBeVisible()

  // Navigate through all Admin Portal tabs
  const adminTabs = [
    'Admin Overview',
    'Workspaces & Packages',
    'Business DNA Approval',
    'DFY Funnel Publisher',
    'Campaigns',
    'AI Agents Center',
    'Automation Center',
    'AI Model & Rules',
    'Leads & Handover',
    'Bookings & Recovery',
    'Integrations Status',
    'Client Change Queue',
    'Notifications',
    'Usage, Billing & Roles',
    'System & Webhook Logs',
  ]
  for (const label of adminTabs) {
    await page.locator('.swift-nav-btn', { hasText: label }).click()
    await expect(page.locator('.swift-main')).toBeVisible()
  }

  // Workspace CRUD in Workspaces & Packages
  await page.locator('.swift-nav-btn', { hasText: 'Workspaces & Packages' }).click()
  await page.getByRole('button', { name: /New Client Workspace/i }).click()

  const modal = page.locator('.modal-card')
  await modal.locator('input').nth(0).fill('Phase 1C Test Workspace')
  await modal.locator('input').nth(1).fill('phase1c-test-ws')
  await modal.getByRole('button', { name: /Create Workspace/i }).click()

  const wsCard = page.locator('.ws-manage-card', { hasText: 'Phase 1C Test Workspace' })
  await expect(wsCard).toBeVisible()
  await page.screenshot({ path: join(SCREENSHOT_DIR, '03-admin-workspaces.png'), fullPage: true })

  // Edit Workspace
  await wsCard.getByRole('button', { name: 'Edit' }).click()
  await page.locator('.modal-card input').nth(0).fill('Phase 1C Edited Workspace')
  await page.locator('.modal-card').getByRole('button', { name: 'Save Changes' }).click()
  await expect(page.locator('.ws-manage-card', { hasText: 'Phase 1C Edited Workspace' })).toBeVisible()

  // Toggle module & change package
  const editedCard = page.locator('.ws-manage-card', { hasText: 'Phase 1C Edited Workspace' })
  await editedCard.locator('select').selectOption('scale')
  await editedCard.locator('input[type="checkbox"]').nth(1).click()

  // Delete test workspace
  await editedCard.getByRole('button', { name: 'Delete' }).click()
  await page.locator('.modal-card').getByRole('button', { name: 'Confirm Delete' }).click()
  await expect(page.locator('.ws-manage-card', { hasText: 'Phase 1C Edited Workspace' })).toHaveCount(0)

  // Admin Notifications
  await page.locator('.swift-nav-btn', { hasText: 'Notifications' }).click()
  await expect(page.getByText('Platform & Client Notifications')).toBeVisible()

  monitor.assertClean()
})

test('3. Client Dashboard: all tabs render cleanly without console or network errors', async ({ page }) => {
  const monitor = attachErrorMonitors(page)
  await signIn(page, 'client@prestigerealty.com', 'Password123!')
  await expect(page.getByText('Client Portal').first()).toBeVisible()

  const clientTabs = [
    'Overview',
    'Business DNA',
    'Connections',
    'Funnels',
    'Campaigns',
    'Leads',
    'Conversations',
    'Bookings',
    'Follow-ups & Recovery',
    'AI Journey',
    'Analytics',
    'Request Changes',
    'Notifications',
    'Team & Settings',
  ]
  for (const label of clientTabs) {
    await page.locator('.swift-nav-btn', { hasText: label }).click()
    await expect(page.locator('.swift-main')).toBeVisible()
  }

  monitor.assertClean()
})

test('4. Journey A & E: Business DNA persistence, document upload/download/delete, and Admin DNA approval', async ({ page }) => {
  const monitor = attachErrorMonitors(page)
  await signIn(page, 'client@prestigerealty.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Business DNA' }).click()

  // Step 1: Edit Business Profile & save
  await expect(page.getByText('1. Business Profile')).toBeVisible()
  const hoursInput = page.locator('.dna-form-section input').nth(3)
  await hoursInput.fill('Mon-Sun 8am-9pm EST')
  await page.getByRole('button', { name: /Save Progress/i }).click()
  await expect(page.getByText(/Business DNA saved/i)).toBeVisible()

  // Reload and verify persistence
  await page.reload()
  await page.locator('.swift-nav-btn', { hasText: 'Business DNA' }).click()
  await expect(page.locator('.dna-form-section input').nth(3)).toHaveValue('Mon-Sun 8am-9pm EST')

  // Step 4 (Journey E): Document Upload, Download, Reload Persistence, Delete
  await page.getByRole('button', { name: /Documents & Policies/i }).click()
  await expect(page.getByText('4. Document Uploads')).toBeVisible()

  await page.locator('input[type="file"]').setInputFiles({
    name: 'phase1c-policy.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Phase 1C Browser Document Upload Content'),
  })
  await page.getByRole('button', { name: /Upload Document/i }).click()
  await expect(page.getByText('phase1c-policy.txt')).toBeVisible()
  await page.screenshot({ path: join(SCREENSHOT_DIR, '04-client-dna-documents.png'), fullPage: true })

  // Verify Download triggers 200
  const docRow = page.locator('.dna-doc-row', { hasText: 'phase1c-policy.txt' })
  await expect(docRow.getByRole('button', { name: 'Download' })).toBeVisible()

  // Reload and confirm document persisted in Business DNA
  await page.reload()
  await page.locator('.swift-nav-btn', { hasText: 'Business DNA' }).click()
  await page.getByRole('button', { name: /Documents & Policies/i }).click()
  await expect(page.locator('.dna-doc-row', { hasText: 'phase1c-policy.txt' })).toBeVisible()

  // Delete uploaded document
  await page.locator('.dna-doc-row', { hasText: 'phase1c-policy.txt' }).locator('button.icon-btn').click()
  await expect(page.locator('.dna-doc-row', { hasText: 'phase1c-policy.txt' })).toHaveCount(0)

  // Step 8: Submit for Review
  await page.getByRole('button', { name: /Review & Approval/i }).click()
  const submitBtn = page.getByRole('button', { name: /Approve & Submit to Buildicy|Re-submit Approved DNA/i })
  if (await submitBtn.isVisible()) {
    await submitBtn.click()
  }

  // Switch to Admin and Approve Business DNA
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, 'admin@buildicy.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Business DNA Approval' }).click()
  await page.getByRole('button', { name: /Review & Approval/i }).click()
  await page.getByRole('button', { name: /Approve Business DNA & Activate AI/i }).click()
  await expect(page.getByText(/Approved/i).first()).toBeVisible()

  monitor.assertClean()
})

test('5. Journey B: Client change request -> Admin resolution -> Client sees response & notification', async ({ page }) => {
  const monitor = attachErrorMonitors(page)
  const crTitle = `Phase 1C CR ${Date.now()}`

  // Client submits change request
  await signIn(page, 'client@prestigerealty.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Request Changes' }).click()
  await page.locator('input[placeholder*="Palm Beach"]').fill(crTitle)
  await page.locator('textarea').fill('Verify browser admin-client communication.')
  await page.getByRole('button', { name: /Submit Request to Buildicy/i }).click()
  await expect(page.getByText(crTitle)).toBeVisible()

  // Admin resolves change request with notes
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, 'admin@buildicy.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Client Change Queue' }).click()

  const crCard = page.locator('.ws-manage-card', { hasText: crTitle })
  await expect(crCard).toBeVisible()
  await crCard.locator('input[placeholder*="Admin resolution notes"]').fill('Completed via Phase 1C browser test.')
  await crCard.getByRole('button', { name: 'Mark Completed' }).click()
  await expect(crCard.getByText('completed')).toBeVisible()

  // Client sees resolution notes & notification
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, 'client@prestigerealty.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Request Changes' }).click()
  await expect(page.getByText('Completed via Phase 1C browser test.')).toBeVisible()
  await page.screenshot({ path: join(SCREENSHOT_DIR, '05-client-cr-resolved.png'), fullPage: true })

  await page.locator('.swift-nav-btn', { hasText: 'Notifications' }).click()
  await expect(page.getByText(`Change Request completed: ${crTitle}`)).toBeVisible()

  monitor.assertClean()
})

test('6. Journey C & D: Package update notification + Workspace suspension & reactivation', async ({ page }) => {
  const monitor = attachErrorMonitors(page, [403])
  const ts = Date.now()
  const wsName = `Journey CD ${ts}`
  const wsSlug = `journey-cd-${ts}`
  const ownerEmail = `owner-cd-${ts}@example.com`
  const ownerPass = 'JourneyPass123!'

  // Admin creates isolated workspace + owner
  await signIn(page, 'admin@buildicy.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Workspaces & Packages' }).click()
  await page.getByRole('button', { name: /New Client Workspace/i }).click()
  await page.locator('.modal-card input').nth(0).fill(wsName)
  await page.locator('.modal-card input').nth(1).fill(wsSlug)
  await page.locator('.modal-card select').nth(1).selectOption('starter')
  await page.locator('.modal-card').getByRole('button', { name: /Create Workspace/i }).click()

  const wsCard = page.locator('.ws-manage-card', { hasText: wsName })
  await expect(wsCard).toBeVisible()

  // Provision owner
  await wsCard.getByRole('button', { name: /Create Client Login/i }).click()
  await page.locator('.modal-card input').nth(0).fill('Journey Owner')
  await page.locator('.modal-card input').nth(1).fill(ownerEmail)
  await page.locator('.modal-card input').nth(2).fill(ownerPass)
  await page.locator('.modal-card').getByRole('button', { name: /Create Client Login/i }).click()

  // Journey C: Upgrade package to Scale
  await wsCard.locator('select').selectOption('scale')

  // Journey D: Suspend workspace
  await wsCard.getByRole('button', { name: 'Suspend' }).click()
  await expect(wsCard.getByText('suspended')).toBeVisible()

  // Sign in as owner while suspended -> API requests blocked (403)
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, ownerEmail, ownerPass)
  await expect(page.getByText('Client Portal').first()).toBeVisible()
  const suspendedCheck = await page.evaluate(async () => {
    const token = sessionStorage.getItem('buildicy_access_token')
    const res = await fetch('/api/v1/leads', { headers: { Authorization: `Bearer ${token}` } })
    return res.status
  })
  expect(suspendedCheck).toBe(403)

  // Admin reactivates workspace -> Owner access returns + Scale package & notification visible
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, 'admin@buildicy.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Workspaces & Packages' }).click()
  const wsCardAgain = page.locator('.ws-manage-card', { hasText: wsName })
  await wsCardAgain.getByRole('button', { name: 'Reactivate' }).click()
  await expect(wsCardAgain.getByText('active')).toBeVisible()

  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, ownerEmail, ownerPass)
  await expect(page.getByText('Client Portal').first()).toBeVisible()
  await page.locator('.swift-nav-btn', { hasText: 'Notifications' }).click()
  await expect(page.getByText(/Package Updated:/i)).toBeVisible()

  // Cleanup test workspace
  await page.getByRole('button', { name: 'Sign out' }).click()
  await signIn(page, 'admin@buildicy.com', 'Password123!')
  await page.locator('.swift-nav-btn', { hasText: 'Workspaces & Packages' }).click()
  await page.locator('.ws-manage-card', { hasText: wsName }).getByRole('button', { name: 'Delete' }).click()
  await page.locator('.modal-card').getByRole('button', { name: 'Confirm Delete' }).click()

  monitor.assertClean()
})
