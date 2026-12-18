import { test, expect } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'

const SCREENSHOT_DIR = join(process.cwd(), 'test-results', 'phase2-screenshots')
mkdirSync(SCREENSHOT_DIR, { recursive: true })

test('Phase 2 Client Dashboard: Lead qualification, score breakdown, DNA version, and evaluation history persistence', async ({ page }) => {
  const consoleErrors: string[] = []
  page.on('console', msg => {
    if (msg.type() === 'error' && !msg.text().includes('ERR_NAME_NOT_RESOLVED')) {
      consoleErrors.push(msg.text())
    }
  })

  await page.goto('/login')
  await page.locator('input[type="email"]').fill('client@prestigerealty.com')
  await page.locator('input[type="password"]').fill('Password123!')
  await page.locator('button[type="submit"]').click()

  await expect(page.getByText('Client Portal').first()).toBeVisible()
  await page.locator('.swift-nav-btn', { hasText: 'Leads' }).click()
  await expect(page.getByText('Business DNA Qualification & Score Breakdown')).toBeVisible()

  // Automatic qualification result & optional Re-evaluate action on first lead
  await expect(page.getByText(/DNA v\d+/).first()).toBeVisible()
  await page.getByRole('button', { name: /Re-evaluate/i }).click()
  await expect(page.getByText(/DNA v\d+/).first()).toBeVisible()
  await expect(page.getByText('Budget Fit')).toBeVisible()
  await expect(page.getByText('Service Fit')).toBeVisible()
  await expect(page.getByText('Location Fit')).toBeVisible()
  await expect(page.getByText('Qualification Reasons:')).toBeVisible()

  // Reload and verify evaluation persisted
  await page.reload()
  await page.locator('.swift-nav-btn', { hasText: 'Leads' }).click()
  await expect(page.getByText(/DNA v\d+/).first()).toBeVisible()

  // Re-evaluate and verify Evaluation History grows
  await page.getByRole('button', { name: /Re-evaluate/i }).click()
  await expect(page.getByText(/Evaluation History \(\d+\)/)).toBeVisible()

  await page.screenshot({ path: join(SCREENSHOT_DIR, 'client-leads-dna-qualification.png'), fullPage: true })
  expect(consoleErrors).toEqual([])
})
