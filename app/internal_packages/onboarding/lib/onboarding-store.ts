import {
  localized,
  Actions,
  AccountStore,
  Account,
  IdentityStore,
  IdentityAuthResponse,
} from 'mailspring-exports';
import { ipcRenderer } from 'electron';
import MailspringStore from 'mailspring-store';

import * as OnboardingActions from './onboarding-actions';
import { RejectedCertificate } from './certificate-review';
import { initialOnboardingPageStack } from './onboarding-flow';
import { bossMailSettings } from './bossmail-presets';

class OnboardingStore extends MailspringStore {
  _account: Account;
  _pageStack: string[];
  // Cleared by any later setAccount, such as submitting the form or going back.
  _confirmServers = false;
  _rejectedCertificates: RejectedCertificate[] = [];

  constructor() {
    super();

    this.listenTo(OnboardingActions.moveToPreviousPage, this._onMoveToPreviousPage);
    this.listenTo(OnboardingActions.moveToPage, this._onMoveToPage);
    this.listenTo(OnboardingActions.setAccount, this._onSetAccount);
    this.listenTo(OnboardingActions.chooseAccountProvider, this._onChooseAccountProvider);
    this.listenTo(OnboardingActions.chooseBossMailPreset, this._onChooseBossMailPreset);
    this.listenTo(OnboardingActions.finishAndAddAccount, this._onFinishAndAddAccount);
    this.listenTo(OnboardingActions.identityJSONReceived, this._onIdentityJSONReceived);

    const { existingAccountJSON } = AppEnv.getWindowProps();
    const identity = IdentityStore.identity();

    this._account = new Account({
      name: identity ? `${identity.firstName || ''} ${identity.lastName || ''}` : '',
      emailAddress: identity ? identity.emailAddress : '',
      settings: {},
    });

    if (existingAccountJSON) {
      // Used when re-adding an account after re-connecting, take the user back
      // to the best page with the most details
      this._account = new Account({}).fromJSON(existingAccountJSON);
      this._pageStack = initialOnboardingPageStack(existingAccountJSON);
    } else {
      // No Mailspring ID is needed to add or use an email account.
      this._pageStack = initialOnboardingPageStack();
    }
  }

  _onOnboardingComplete = () => {
    // When account JSON is received, we want to notify external services
    // that it succeeded. Unfortunately in this case we're likely to
    // close the window before those requests can be made. We add a short
    // delay here to ensure that any pending requests have a chance to
    // clear before the window closes.
    setTimeout(() => {
      ipcRenderer.send('account-setup-successful');
    }, 100);
  };

  _onChooseAccountProvider = (provider: string) => {
    const nextPage =
      provider === 'gmail'
        ? 'account-settings-gmail'
        : provider === 'office365'
          ? 'account-settings-o365'
          : provider === 'outlook'
            ? 'account-settings-outlook'
            : 'account-settings';

    // Don't carry over any type-specific account information
    this._onSetAccount(
      new Account({
        emailAddress: this._account.emailAddress,
        name: this._account.name,
        settings: {},
        provider,
      })
    );

    this._onMoveToPage(nextPage);
  };

  _onChooseBossMailPreset = (host: string) => {
    this._account = new Account({
      provider: 'imap',
      settings: bossMailSettings(host),
    });
    this._pageStack = ['account-choose', 'account-settings'];
    this.trigger();
  };

  _onSetAccount = (
    acct: Account,
    {
      confirmServers = false,
      rejectedCertificates = [],
    }: { confirmServers?: boolean; rejectedCertificates?: RejectedCertificate[] } = {}
  ) => {
    if (!(acct instanceof Account)) {
      throw new Error('OnboardingActions.setAccount expects an Account instance.');
    }
    this._account = acct;
    this._confirmServers = confirmServers;
    this._rejectedCertificates = rejectedCertificates;
    this.trigger();
  };

  _onMoveToPreviousPage = () => {
    if (this._pageStack.length <= 1) return;
    this._pageStack.pop();
    this.trigger();
  };

  _onMoveToPage = (page: string) => {
    this._pageStack.push(page);
    this.trigger();
  };

  _onIdentityJSONReceived = async (json: IdentityAuthResponse) => {
    const isFirstAccount = AccountStore.accounts().length === 0;
    const emptyAccount = this._account.clone();

    if ('skipped' in json) {
      await IdentityStore.saveIdentity(null);
    } else {
      await IdentityStore.saveIdentity(json);

      emptyAccount.name = `${json.firstName || ''} ${json.lastName || ''}`;
      emptyAccount.emailAddress = json.emailAddress;
    }

    setTimeout(() => {
      if (isFirstAccount) {
        this._onSetAccount(emptyAccount);
        OnboardingActions.moveToPage('account-choose');
      } else {
        this._onOnboardingComplete();
      }
    }, 1000);
  };

  _onFinishAndAddAccount = async (account: Account) => {
    const isFirstAccount = AccountStore.accounts().length === 0;
    // Matched the way addAccount matches the account it updates.
    const isReconnect = AccountStore.accounts().some(
      (a) => a.id === account.id || a.emailAddress === account.emailAddress
    );

    try {
      const stored = await AccountStore.addAccount(account);
      if (isReconnect) {
        // The account's sync process is still running with its old settings.
        Actions.restartAccountSync(stored);
      }
    } catch (e) {
      AppEnv.reportError(e);
      AppEnv.showErrorDialog({
        title: localized('Unable to Add Account'),
        message: localized(
          'Sorry, something went wrong when this account was added to Mailspring. If you do not see the account, try linking it again. %@',
          e.toString()
        ),
      });
    }

    AppEnv.displayWindow();

    if (isFirstAccount) {
      this._onMoveToPage('initial-preferences');
    } else {
      // let them see the "success" screen for a moment
      // before the window is closed.
      setTimeout(() => {
        this._onOnboardingComplete();
      }, 2000);
    }
  };

  page() {
    return this._pageStack[this._pageStack.length - 1];
  }

  pageDepth() {
    return this._pageStack.length;
  }

  account() {
    return this._account;
  }

  confirmServers() {
    return this._confirmServers;
  }

  rejectedCertificates() {
    return this._rejectedCertificates;
  }
}

export default new OnboardingStore();
