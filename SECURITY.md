# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub's
[private vulnerability reporting](https://docs.github.com/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository rather than in a public issue. Include the affected component (extension, local relay, phone
remote, external screen, installer), the version shown in `chrome://extensions`, and steps to reproduce.

You will get an acknowledgement as soon as possible. Fixes are released as a new version of the ZIP download.

## Supported versions

Only the latest release receives fixes.

## Scope notes

- ScrollKit has no server of its own. The relay runs on your computer, on `127.0.0.1` by default; `--lan` opens it to
  devices on your private network only, over plain HTTP. Use it on networks you trust.
- The extension uses your existing X session in your browser and never sends X credentials to the relay, your
  phone or another screen.

See [docs/SECURITY-AUDIT.md](docs/SECURITY-AUDIT.md) for the threat model and the controls in place.
