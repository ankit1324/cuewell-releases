# Cuewell releases

Downloads and the update feed for **Cuewell**, an AI interview practice and preparation app for macOS, Windows and Linux.

**Website:** https://cuewell.chaudharyankit.in
**Latest version:** [Releases](https://github.com/ankit1324/cuewell-releases/releases/latest)
**Status:** [![uptime](https://github.com/ankit1324/cuewell-releases/actions/workflows/uptime.yml/badge.svg)](https://github.com/ankit1324/cuewell-releases/actions/workflows/uptime.yml)

| System | File |
|---|---|
| macOS, Apple silicon | `Cuewell-<version>-mac-arm64.dmg` |
| macOS, Intel | `Cuewell-<version>-mac-x64.dmg` |
| Windows | `Cuewell-<version>-win-x64-setup.exe` (or `-portable.exe`) |
| Linux | `Cuewell-<version>-linux-x86_64.AppImage` or `-linux-amd64.deb` |

Check a download with `SHA256SUMS.txt` from the same release:

```bash
shasum -a 256 -c SHA256SUMS.txt --ignore-missing
```

## Problems and questions

Open an [issue](https://github.com/ankit1324/cuewell-releases/issues). For security problems, use [private vulnerability reporting](https://github.com/ankit1324/cuewell-releases/security/advisories/new) instead.

This repository holds release files only. Third-party notices ship inside the app (`NOTICE` and the `licenses/` folder).
