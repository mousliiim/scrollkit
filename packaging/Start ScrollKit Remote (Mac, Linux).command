#!/bin/sh
# Double-click (macOS) or run (Linux) to start the ScrollKit phone remote. Prepares Node.js the first time if needed.
cd "$(dirname "$0")" || exit 1
if [ -f remote/start-remote.sh ]; then exec sh remote/start-remote.sh "$@"; fi
echo 'ScrollKit: remote/start-remote.sh is missing. Extract the whole ScrollKit.zip first.'
exit 1
