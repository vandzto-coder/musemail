/**
 * Mailspring ID is not part of Muse Workbench's account setup. The sole
 * onboarding entry point is the local email-provider picker. Existing account
 * reconnection still resumes at the last relevant setup page.
 */
export function initialOnboardingPageStack(existingAccountJSON?: { provider?: string } | null) {
  if (!existingAccountJSON) return ['account-choose'];

  switch (existingAccountJSON.provider) {
    case 'gmail':
      return ['account-choose', 'account-settings-gmail'];
    case 'office365':
      return ['account-choose', 'account-settings-o365'];
    case 'outlook':
      return ['account-choose', 'account-settings-outlook'];
    case 'imap':
      return ['account-choose', 'account-settings', 'account-settings-imap'];
    default:
      return ['account-choose', 'account-settings'];
  }
}
