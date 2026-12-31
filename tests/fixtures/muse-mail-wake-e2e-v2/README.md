# Synthetic Muse mail-wake E2E fixture

This directory contains only synthetic protocol snapshots for revisions 001–012 and synthetic remote-link pairing data. It has no production mailbox records, message bodies, attachments, credentials, or user profile state.

The test harness tests/muse-mail-wake-portable-e2e-v2.cjs serves the data from a loopback mock API. The test does not contact GitHub or a mail server. The packaged executable may be selected with MUSE_WORKBENCH_E2E_EXECUTABLE; test output is written under the ignored artifacts/ directory.
