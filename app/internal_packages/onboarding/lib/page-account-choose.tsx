import React from 'react';
import { localized } from 'mailspring-exports';
import { RetinaImg } from 'mailspring-component-kit';
import * as OnboardingActions from './onboarding-actions';
import AccountProviders from './account-providers';

export default class AccountChoosePage extends React.Component<{ account?: object }> {
  static displayName = 'AccountChoosePage';

  _renderProviders() {
    return AccountProviders.map(({ icon, displayName, provider }) => (
      <div
        key={provider}
        className={`provider ${provider}`}
        onClick={() => OnboardingActions.chooseAccountProvider(provider)}
      >
        <div className="icon-container">
          <RetinaImg name={icon} mode={RetinaImg.Mode.ContentPreserve} className="icon" />
        </div>
        <span className="provider-name">{displayName}</span>
      </div>
    ));
  }

  render() {
    return (
      <div className="page account-choose">
        <h2>{localized('Connect an email account')}</h2>
        <div className="provider-list">{this._renderProviders()}</div>
        <div className="bossmail-presets">
          <h3>{localized('BossMail quick setup')}</h3>
          <button
            className="btn"
            onClick={() => OnboardingActions.chooseBossMailPreset('hw.chinaemail.cn')}
          >
            {localized('Hong Kong server (recommended)')}
          </button>
          <button
            className="btn"
            onClick={() => OnboardingActions.chooseBossMailPreset('f.chinaemail.cn')}
          >
            {localized('US fallback server')}
          </button>
          <p>{localized('Server, port, and encryption settings remain editable.')}</p>
        </div>
      </div>
    );
  }
}
