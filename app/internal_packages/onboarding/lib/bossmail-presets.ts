export interface BossMailPreset {
  imap_host: string;
  imap_port: number;
  imap_security: 'SSL / TLS';
  smtp_host: string;
  smtp_port: number;
  smtp_security: 'SSL / TLS';
  imap_allow_insecure_ssl: false;
  smtp_allow_insecure_ssl: false;
  smtp_verification: 'login';
  create_helper_folders: false;
}

export const BossMailPresets: Record<string, BossMailPreset> = {
  'hw.chinaemail.cn': {
    imap_host: 'hw.chinaemail.cn',
    imap_port: 993,
    imap_security: 'SSL / TLS',
    smtp_host: 'hw.chinaemail.cn',
    smtp_port: 465,
    smtp_security: 'SSL / TLS',
    imap_allow_insecure_ssl: false,
    smtp_allow_insecure_ssl: false,
    smtp_verification: 'login',
    create_helper_folders: false,
  },
  'f.chinaemail.cn': {
    imap_host: 'f.chinaemail.cn',
    imap_port: 993,
    imap_security: 'SSL / TLS',
    smtp_host: 'f.chinaemail.cn',
    smtp_port: 465,
    smtp_security: 'SSL / TLS',
    imap_allow_insecure_ssl: false,
    smtp_allow_insecure_ssl: false,
    smtp_verification: 'login',
    create_helper_folders: false,
  },
};

export function bossMailSettings(host: string) {
  const preset = BossMailPresets[host];
  if (!preset) throw new Error(`Unsupported BossMail server preset: ${host}`);
  return {
    ...preset,
    imap_username: '',
    imap_password: '',
    smtp_username: '',
    smtp_password: '',
  };
}

const BOSSMAIL_HOSTS = new Set(Object.keys(BossMailPresets));

/** Reapply safety flags to BossMail settings on account add, edit, and reconnect. */
export function applyBossMailSafetySettings<T extends { settings: Record<string, any> }>(
  account: T
): T {
  const hosts = [account.settings.imap_host, account.settings.smtp_host].map((host) =>
    typeof host === 'string' ? host.trim().toLowerCase().replace(/\.$/, '') : ''
  );
  if (hosts.some((host) => BOSSMAIL_HOSTS.has(host))) {
    account.settings.smtp_verification = 'login';
    account.settings.create_helper_folders = false;
  }
  return account;
}
