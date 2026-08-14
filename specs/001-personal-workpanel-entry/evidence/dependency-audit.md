# Dependency audit

- Dependency: `keyring 4.1.6`
- Enabled features: `v1`, `windows-native-keyring-store`; default features disabled
- Resolved Windows backend: `windows-native-keyring-store 1.1.0`
- License: MIT OR Apache-2.0
- Purpose: store only the short-lived Connector session token in Windows Credential Manager
- Verification: `cargo check` completed successfully on Windows on 2026-08-14
- Boundary: no account password or WorkPanel upstream JWT is passed to the native credential command
