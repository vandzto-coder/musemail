import { applyBossMailSafetySettings, bossMailSettings } from '../lib/bossmail-presets';

describe('BossMail setup presets', () => {
  it('uses the Hong Kong IMAP and SMTP endpoints with verified TLS defaults', () => {
    const settings = bossMailSettings('hw.chinaemail.cn');
    expect(settings.imap_host).toEqual('hw.chinaemail.cn');
    expect(settings.imap_port).toEqual(993);
    expect(settings.imap_security).toEqual('SSL / TLS');
    expect(settings.smtp_host).toEqual('hw.chinaemail.cn');
    expect(settings.smtp_port).toEqual(465);
    expect(settings.smtp_security).toEqual('SSL / TLS');
    expect(settings.imap_allow_insecure_ssl).toEqual(false);
    expect(settings.smtp_allow_insecure_ssl).toEqual(false);
    expect(settings.smtp_verification).toEqual('login');
    expect(settings.create_helper_folders).toEqual(false);
  });

  it('offers the US fallback with editable settings', () => {
    const settings = bossMailSettings('f.chinaemail.cn');
    expect(settings.imap_host).toEqual('f.chinaemail.cn');
    expect(settings.smtp_host).toEqual('f.chinaemail.cn');
    expect(settings.smtp_port).toEqual(465);
  });

  it('requires an explicitly supported server preset', () => {
    expect(() => bossMailSettings('example.test')).toThrow();
  });

  it('reapplies the safe SMTP and folder settings on reconnect', () => {
    const account = {
      settings: {
        imap_host: ' HW.CHINAEMAIL.CN. ',
        smtp_host: 'f.chinaemail.cn',
        smtp_verification: 'message',
        create_helper_folders: true,
      },
    };

    expect(applyBossMailSafetySettings(account)).toBe(account);
    expect(account.settings.smtp_verification).toEqual('login');
    expect(account.settings.create_helper_folders).toEqual(false);
  });

  it('does not change non-BossMail account settings', () => {
    const account = {
      settings: {
        imap_host: 'imap.example.test',
        smtp_host: 'smtp.example.test',
        smtp_verification: 'message',
        create_helper_folders: true,
      },
    };

    expect(applyBossMailSafetySettings(account)).toBe(account);
    expect(account.settings.smtp_verification).toEqual('message');
    expect(account.settings.create_helper_folders).toEqual(true);
  });
});
