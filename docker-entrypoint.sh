#!/bin/sh
set -eu

fail() {
    echo "[entrypoint] ERROR: $*" >&2
    exit 1
}

# Docker can create a root-owned .config parent for the nested Settings mount.
# Prepare only the container-private parent; never traverse or chown host mounts.
prepare_config_home() {
    config_home="$HOST_HOME/.config"
    [ ! -L "$config_home" ] || fail "HOME/.config must not be a symlink"
    if [ ! -e "$config_home" ]; then
        mkdir -m 700 -- "$config_home" || fail "Cannot create container-private HOME/.config"
    fi
    [ -d "$config_home" ] || fail "HOME/.config must be a directory"
    [ "$(realpath "$config_home")" = "$config_home" ] || fail "HOME/.config must be canonical"
    [ "$(findmnt -n -o TARGET -T "$config_home")" = / ] \
        || fail "HOME/.config must remain container-private; mount selected children only"
    chown -h -- "$HOST_UID:$HOST_GID" "$config_home" \
        || fail "Cannot prepare container-private HOME/.config ownership"
}

[ -n "${DASHBOARD_PASSWORD:-}" ] || fail "DASHBOARD_PASSWORD must be set to a non-empty value"
[ "$(id -u)" = 0 ] || fail "Start the entrypoint as root; it drops privileges before hooks and the server"
case "${HOST_USER:-}" in ''|*[!a-zA-Z0-9_-]*|[!a-zA-Z_]*) fail "HOST_USER must be a valid non-root account name" ;; esac
for number in "${HOST_UID:-}" "${HOST_GID:-}"; do
    case "$number" in ''|*[!0-9]*) fail "HOST_UID and HOST_GID must be numeric" ;; esac
done
[ "$HOST_UID" -gt 0 ] && [ "$HOST_GID" -gt 0 ] || fail "Root UID/GID is not supported"
case "$HOST_UID:$HOST_GID" in 0*|*:0*) fail "Identity IDs must not have leading zeroes" ;; esac
[ "$HOST_UID" -le 2147483647 ] && [ "$HOST_GID" -le 2147483647 ] || fail "Identity IDs are out of range"
[ "$HOST_USER" != root ] || fail "Root operator identity is not supported"
case "${HOST_HOME:-}" in /*) ;; *) fail "HOST_HOME must be an absolute Docker-host home path" ;; esac
case "$HOST_HOME/" in
    /|//|*/../*|*/./*|*//*|/app/*|/data/*|/dashboard-history/*|/dashboard-ai/*|/opt/*|/etc/*|/usr/*|/var/*|/root/*|/bin/*|/sbin/*|/dev/*|/proc/*|/sys/*|/run/*|/tmp/*)
        fail "HOST_HOME must be a dedicated non-system home path" ;;
esac
case "$HOST_HOME" in *[!a-zA-Z0-9_./\ -]*) fail "HOST_HOME contains unsupported characters" ;; esac

DOCKER_SOCKET=/var/run/docker.sock
[ -S "$DOCKER_SOCKET" ] || fail "$DOCKER_SOCKET is missing or is not a Unix socket; mount the host Docker socket here"
DOCKER_GID=$(stat -Lc '%g' "$DOCKER_SOCKET") || fail "Cannot read the group ID of $DOCKER_SOCKET"
case "$DOCKER_GID" in ''|*[!0-9]*) fail "Invalid group ID for $DOCKER_SOCKET" ;; esac

# Never rename or take over an unrelated image account.
ACCOUNT=$(getent passwd "$HOST_USER" || true)
UID_ACCOUNT=$(getent passwd "$HOST_UID" || true)
if [ -n "$UID_ACCOUNT" ]; then
    [ "$(printf '%s' "$UID_ACCOUNT" | cut -d: -f1)" = "$HOST_USER" ] \
        || fail "HOST_UID $HOST_UID belongs to another image account"
fi
if [ -n "$ACCOUNT" ]; then
    [ "$(printf '%s' "$ACCOUNT" | cut -d: -f3)" = "$HOST_UID" ] \
        && [ "$(printf '%s' "$ACCOUNT" | cut -d: -f4)" = "$HOST_GID" ] \
        && [ "$(printf '%s' "$ACCOUNT" | cut -d: -f6)" = "$HOST_HOME" ] \
        || fail "Existing HOST_USER does not match HOST_UID, HOST_GID and HOST_HOME"
fi
if ! getent group "$HOST_GID" >/dev/null 2>&1; then
    groupadd --gid "$HOST_GID" "dashboard-$HOST_GID" || fail "Cannot create operator primary group"
fi
if [ -z "$ACCOUNT" ]; then
    useradd --no-create-home --uid "$HOST_UID" --gid "$HOST_GID" \
        --home-dir "$HOST_HOME" --shell /bin/zsh "$HOST_USER" || fail "Cannot create operator account"
fi
if ! getent group "$DOCKER_GID" >/dev/null 2>&1; then
    groupadd --gid "$DOCKER_GID" "docker-host-$DOCKER_GID" || fail "Cannot create Docker socket group"
fi
DOCKER_GROUP=$(getent group "$DOCKER_GID" | cut -d: -f1)
usermod -aG "$DOCKER_GROUP" "$HOST_USER" || fail "Cannot add operator to Docker socket group"

# An explicit socket grants broad tailscaled control. Never change host permissions.
if [ -n "${TAILSCALE_SOCKET:-}" ]; then
    [ "$TAILSCALE_SOCKET" = /var/run/tailscale/tailscaled.sock ] || fail "Unexpected TAILSCALE_SOCKET mount target"
    [ -S "$TAILSCALE_SOCKET" ] || fail "Tailscale socket is missing or is not a Unix socket"
    TAILSCALE_GID=$(stat -Lc '%g' "$TAILSCALE_SOCKET") || fail "Cannot read Tailscale socket group"
    case "$TAILSCALE_GID" in ''|*[!0-9]*) fail "Invalid Tailscale socket group" ;; esac
    if ! getent group "$TAILSCALE_GID" >/dev/null 2>&1; then
        groupadd --gid "$TAILSCALE_GID" "tailscale-host-$TAILSCALE_GID" || fail "Cannot create Tailscale socket group"
    fi
    TAILSCALE_GROUP=$(getent group "$TAILSCALE_GID" | cut -d: -f1)
    usermod -aG "$TAILSCALE_GROUP" "$HOST_USER" || fail "Cannot add operator to Tailscale socket group"
fi

# Validate the home before touching storage. It must remain container-private.
HOME_PARENT="$HOST_HOME"
while [ ! -e "$HOME_PARENT" ]; do HOME_PARENT=$(dirname "$HOME_PARENT"); done
[ "$(realpath "$HOME_PARENT")" = "$HOME_PARENT" ] || fail "HOST_HOME must not have symlink parents"
[ "$(findmnt -n -o TARGET -T "$HOME_PARENT")" = / ] || fail "Do not mount the host home or a parent; mount selected resources only"
if [ ! -e "$HOST_HOME" ]; then mkdir -p "$HOST_HOME"; fi
[ ! -L "$HOST_HOME" ] || fail "HOST_HOME must not be a symlink"
[ "$(realpath "$HOST_HOME")" = "$HOST_HOME" ] || fail "HOST_HOME must be canonical without symlink parents"
[ "$(findmnt -n -o TARGET -T "$HOST_HOME")" = / ] || fail "Do not mount the host home or a parent; mount selected resources only"
# Reserved for dashboard-owned named volumes, never HOME or host workspaces.
mkdir -p /data /dashboard-history
chown -hR -P "$HOST_UID:$HOST_GID" /data /dashboard-history
if [ "${AI_ENABLED:-}" = 1 ]; then
    [ ! -L /dashboard-ai ] && [ "$(findmnt -n -o TARGET -T /dashboard-ai)" = /dashboard-ai ] \
        || fail "Mount a dedicated named volume at /dashboard-ai"
    AI_OWNER=$(stat -c '%u' /dashboard-ai)
    [ "$AI_OWNER" = 0 ] || [ "$AI_OWNER" = "$HOST_UID" ] \
        || fail "AI volume belongs to another UID. Migrate ownership explicitly while stopped."
    # Change only the mount root. Do not traverse user-owned links as root.
    chown "$HOST_UID:$HOST_GID" /dashboard-ai
    chmod 700 /dashboard-ai
fi
chown "$HOST_UID:$HOST_GID" "$HOST_HOME"
prepare_config_home
printf '%s ALL=(root) NOPASSWD:ALL\n' "$HOST_USER" > /etc/sudoers.d/dashboard-operator
chmod 0440 /etc/sudoers.d/dashboard-operator
export HOME="$HOST_HOME" USER="$HOST_USER" LOGNAME="$HOST_USER" SHELL=/bin/zsh
export PATH="/opt/dashboard-tools/bin:$HOME/.local/bin:$PATH"
export HISTFILE=/dashboard-history/.zsh_history

# runuser initializes supplementary groups and preserves the primary group.
exec runuser -u "$HOST_USER" -- /bin/sh -c '
    set -eu
    test -r /var/run/docker.sock && test -w /var/run/docker.sock || {
        echo "[entrypoint] ERROR: Docker socket is not readable and writable by $USER" >&2
        exit 1
    }
    if [ -n "${TAILSCALE_SOCKET:-}" ]; then
        test -r "$TAILSCALE_SOCKET" && test -w "$TAILSCALE_SOCKET" || {
            echo "[entrypoint] ERROR: Tailscale socket is not accessible by $USER; review host operator permissions" >&2
            exit 1
        }
    fi
    # Validate the actual agent protocol after privilege dropping, before any hook.
    # ssh-add exits 1 for an empty agent and 2 when it cannot contact the agent.
    if [ -z "${SSH_AUTH_SOCK:-}" ]; then
        echo "[entrypoint] No SSH agent is connected. Git over SSH is unavailable until an agent is selected in Settings."
    else
        test -S "$SSH_AUTH_SOCK" || {
            echo "[entrypoint] ERROR: SSH_AUTH_SOCK must name the mounted Docker-host SSH agent socket" >&2
            exit 1
        }
        agent_status=0
        timeout 5 ssh-add -l >/dev/null 2>&1 || agent_status=$?
        case "$agent_status" in
            0) ;;
            1) echo "[entrypoint] SSH agent connected, but no identities are loaded" ;;
            *) echo "[entrypoint] ERROR: Host SSH agent is unreachable by $USER. Check the SSH agent socket setting and operator UID/socket permissions. No private-key fallback is available." >&2; exit 1 ;;
        esac
    fi
    if [ "${DEVHARBOUR_KNOWN_HOSTS:-}" = 1 ]; then
        test -f /etc/ssh/ssh_known_hosts && test -r /etc/ssh/ssh_known_hosts || {
            echo "[entrypoint] ERROR: The known_hosts file setting must mount a readable regular file" >&2
            exit 1
        }
    fi
    test -w "$HOME" || { echo "[entrypoint] ERROR: HOME is not writable" >&2; exit 1; }
    for name in .zshrc .bashrc; do
        if [ ! -e "$HOME/$name" ] && [ ! -L "$HOME/$name" ]; then
            cp "/opt/dashboard-shell/$name" "$HOME/$name"
        fi
    done
    if [ -n "${1:-}" ]; then
        case "$1" in *[!a-zA-Z0-9_-]*) echo "Invalid bundled hook name" >&2; exit 1 ;; esac
        found=false
        for hook in /opt/dashboard/plugins/*-"$1".sh; do
            [ -f "$hook" ] || continue
            "$hook"
            found=true
            break
        done
        "$found" || { echo "Unknown bundled hook: $1" >&2; exit 1; }
    fi
    for hook in /docker-entrypoint.d/*.sh; do
        if [ -f "$hook" ] && [ -x "$hook" ]; then "$hook"; fi
    done
    if [ "${AI_ENABLED:-}" = 1 ]; then
        exec /opt/dashboard-ai/state.sh node build/server.js
    fi
    exec node build/server.js
' dashboard-runtime "$@"
