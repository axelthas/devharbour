#!/usr/bin/env bash
# Attach dashboard terminal commands to its one owned OpenCode server.
# OpenCode 2.4.4 rejects --server for commands that only edit local files or manage
# the binary (for example plugin add). Those run unchanged against the same home, and
# commands that change the global configuration reload the server afterwards.
set -euo pipefail

readonly OPENCODE="$HOME/.opencode/bin/opencode"

# Succeed when the command does not accept --server in OpenCode 2.4.4.
local_command() {
    case "${1:-} ${2:-}" in
        'plugin add' | 'plugin add '* | 'plugin remove' | 'plugin remove '* | 'mcp add' | 'mcp add '* | 'debug paths'*) return 0 ;;
    esac
    case "${1:-}" in
        upgrade | update | uninstall | acp | pair | serve | service) return 0 ;;
    esac
    return 1
}

# Succeed when the command changes the global OpenCode configuration.
changes_config() {
    case "${1:-} ${2:-}" in
        'plugin add'* | 'plugin remove'* | 'mcp add'*) return 0 ;;
    esac
    return 1
}

# Read the endpoint and password. The runtime publishes them only after an authenticated readiness check.
load_server() {
    [[ -s /dashboard-ai/server-url && -s /dashboard-ai/server-password ]] || return 1
    endpoint=$(cat /dashboard-ai/server-url)
    [[ "$endpoint" =~ ^http://127\.0\.0\.1:[1-9][0-9]{0,4}$ ]] || return 1
    export OPENCODE_PASSWORD
    OPENCODE_PASSWORD=$(cat /dashboard-ai/server-password)
}

main() {
    local endpoint status
    if local_command "$@"; then
        changes_config "$@" || exec "$OPENCODE" "$@"
        status=0
        "$OPENCODE" "$@" || status=$?
        # Apply the new configuration to the running dashboard server.
        if [[ $status -eq 0 ]] && load_server; then
            "$OPENCODE" --server "$endpoint" reload >/dev/null 2>&1 ||
                echo 'Could not reload the dashboard OpenCode server. Restart AI to apply the change.' >&2
        fi
        exit "$status"
    fi
    if ! load_server; then
        echo 'Dashboard OpenCode is not ready. Check AI status and container logs.' >&2
        exit 1
    fi
    exec "$OPENCODE" --server "$endpoint" "$@"
}
main "$@"
