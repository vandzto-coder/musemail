import { initialOnboardingPageStack } from '../lib/onboarding-flow';

describe('Muse Workbench onboarding without Mailspring ID', function () {
  it('opens the local email provider picker on first run with no identity', () => {
    expect(initialOnboardingPageStack()).toEqual(['account-choose']);
  });

  it('keeps the native reconnect flow for an IMAP account', () => {
    expect(initialOnboardingPageStack({ provider: 'imap' })).toEqual([
      'account-choose',
      'account-settings',
      'account-settings-imap',
    ]);
  });
});
