# Security Policy

QA Assistant is a fork of [MarkuprPlus](https://github.com/hashfunction/MarkuprPlus). Report vulnerabilities in the original project to its maintainers; this policy covers QA Assistant.

## Supported Versions

Only the latest QA Assistant release receives security fixes.

| Version         | Supported |
| --------------- | --------- |
| Latest release  | Yes       |
| Older releases  | No        |

## Reporting a Vulnerability

**Do not open a public issue for security vulnerabilities.**

Report it privately through GitHub: open the [Security tab](https://github.com/quiche-lorraine/qa-assistant/security) of the repository and choose **Report a vulnerability**. Include:

- A description of the vulnerability
- Steps to reproduce or a proof-of-concept
- The affected version(s)
- Any suggested remediation (optional)

### Response Timeline

QA Assistant is maintained by a small studio, so these are targets rather than guarantees:

- **Acknowledgment:** Within 7 days of your report.
- **Fix target:** As soon as possible for confirmed vulnerabilities, depending on severity.
- **Disclosure:** Coordinated with the reporter once a fix is released.

### What Counts as a Security Issue

- Data leaks (session recordings, transcripts, or settings exposed unintentionally)
- Code injection (XSS, command injection, or unsafe eval paths)
- Permission escalation (bypassing screen, microphone or file access checks)
- Credential exposure (API keys written to logs, unencrypted storage, or clipboard leaks)

### Credit

Security reporters will be credited in the CHANGELOG unless they prefer to remain anonymous. Let us know your preference when reporting.
