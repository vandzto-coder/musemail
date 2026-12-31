# Muse Workbench contributor instructions

## Project context

我是 Rahm。我就职于深圳思迪科科技有限公司（CDTECH electronics），业务产品为 2.4–15.6 英寸 TFT-LCD display 与 Touch Panel。

## Engineering rules

- This is an independent Mailspring 2.0.3 fork. Preserve upstream license and copyright notices.
- Keep the client responsible for presentation and mail operations; Muse snapshots remain read-only input.
- Virtual-directory membership is exact-only. Never infer a mail association or write classification changes to IMAP.
- Use synthetic fixtures and loopback/mock APIs for automated tests. Do not connect a real mailbox, production Muse repository, or real GitHub credentials in CI.
- Never commit PATs, 1.TXT, .env files, account configuration, protocol binding files, SQLite databases, real email headers/bodies/attachments, user exports, node_modules, build output, screenshots from real mail, or temporary profiles.
- The real-PAT production-flow test is opt-in and must not be enabled in public cloud CI.
- Keep both root and app/ dependency lockfiles with their matching package manifests.
- Avoid editing generated binaries or packaged artifacts. Build outputs belong under ignored artifacts/.
