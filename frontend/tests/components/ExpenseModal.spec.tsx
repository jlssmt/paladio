import { test, expect } from '@playwright/experimental-ct-react';
import { ExpenseModal } from '../../src/components/trip-workspace/costs/ExpenseModal';

test.describe('ExpenseModal Component', () => {
  test('uses the portaled styled Category menu without growing modal scroll', async ({ mount, page }) => {
    await page.setViewportSize({ width: 600, height: 435 });
    await mount(<ExpenseModal participants={[]} onClose={() => {}} onSave={async () => true} />);

    const dialog = page.getByRole('dialog');
    const category = dialog.getByRole('button', { name: 'Category' });
    await category.scrollIntoViewIfNeeded();
    const form = dialog.locator('form');
    const before = await form.evaluate((node) => node.scrollHeight);
    await category.click();
    const menu = dialog.getByRole('listbox');
    await expect(menu).toBeVisible();
    expect(await menu.evaluate((node) => node.parentElement === document.querySelector('[role="dialog"]'))).toBe(true);
    expect(await menu.evaluate((node) => node.closest('form'))).toBeNull();
    expect(await menu.evaluate((node) => node.closest('[role="dialog"]')?.getAttribute('aria-modal'))).toBe('true');
    expect(await menu.evaluate((node) => getComputedStyle(node).position)).toBe('fixed');
    expect(await menu.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return document.elementFromPoint(rect.left + 8, rect.top + 8)?.closest('[role="listbox"]') === node;
    })).toBe(true);
    await expect(menu).toHaveAttribute('data-origin', 'bottom-left');
    const bounds = await menu.evaluate((node) => {
      const rect = node.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom };
    });
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.bottom).toBeLessThanOrEqual(await page.evaluate(() => window.innerHeight));
    expect(await form.evaluate((node) => node.scrollHeight)).toBe(before);
    await menu.getByRole('option', { name: 'Other' }).click();
    await expect(category).toContainText('Other');
    expect(await form.evaluate((node) => node.scrollHeight)).toBe(before);
  });

  test('dismisses the portaled Category menu on Escape and outside click', async ({ mount, page }) => {
    await mount(<ExpenseModal participants={[]} onClose={() => {}} onSave={async () => true} />);

    const category = page.getByRole('button', { name: 'Category' });
    const menu = page.getByRole('listbox');
    await category.click();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    await category.click();
    await page.getByRole('heading', { name: 'Add Trip Expense' }).click();
    await expect(menu).toHaveCount(0);
  });

  test('allows changing currency via wheel spinner and displays live converted default currency', async ({ mount, page }) => {
    let savedData: any = null;

    await mount(
      <ExpenseModal
        participants={[
          {
            id: 'p-1',
            trip_id: 'trip-1',
            name: 'Alice',
            role: 'organizer',
            created_at: new Date().toISOString(),
          },
          {
            id: 'p-2',
            trip_id: 'trip-1',
            name: 'Bob',
            role: 'traveler',
            created_at: new Date().toISOString(),
          },
        ]}
        defaultCurrency="EUR"
        destinationCurrency="JPY"
        onClose={() => {}}
        onSave={async (data) => {
          savedData = data;
          return true;
        }}
      />
    );

    // Verify modal is rendered
    await expect(page.getByText('Add Trip Expense')).toBeVisible();

    // Fill description
    const descInput = page.getByPlaceholder('e.g. 4x4 hire, ten days');
    await descInput.fill('Tokyo Sushi Feast');

    // Fill amount in JPY (default destination currency is JPY)
    const amountInput = page.getByPlaceholder('0.00');
    await amountInput.fill('15000');

    // Verify live conversion preview to default currency (EUR) is shown
    await expect(page.getByText(/in default currency \(EUR\)/i)).toBeVisible();

    // Click the currency spinner button to open wheel picker
    const currencyButton = page.getByTitle('Change payment currency');
    await currencyButton.click();

    // Verify wheel picker is open and contains European Union (1st) and Japan (2nd)
    await expect(page.getByText('Select Currency')).toBeVisible();
    await expect(page.getByText('European Union', { exact: true })).toBeVisible();

    // Select European Union
    await page.getByText('European Union', { exact: true }).click();
    const confirmButton = page.getByRole('button', { name: /Use European Union/i });
    await confirmButton.click();

    // Verify button now displays EUR
    await expect(currencyButton).toContainText('EUR');

    // Submit the form
    await page.getByRole('button', { name: 'Save Expense' }).click();

    // Verify saved data has currency EUR and amount 15000
    expect(savedData).not.toBeNull();
    expect(savedData.currency).toBe('EUR');
    expect(savedData.amount).toBe(15000);
    expect(savedData.description).toBe('Tokyo Sushi Feast');
  });
});
