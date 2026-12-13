#!/bin/bash
# Run the dashboard: pull the published image, or build and verify this checkout.
# Explicit flags are the only deployment inputs. Tailscale mode is Linux-only,
# uses host networking, and keeps the dashboard and service gateway on loopback.
# Named volumes persist. The selected image has full Docker operator access.
set -euo pipefail

# Stop before starting later phases.
fail() { printf 'ERROR: %s\n' "$*" >&2; exit 1; }

# Print the complete flag grammar without daemon access or credentials.
usage() {
  cat <<'HELP'
Usage: bash scripts/run-dashboard.sh [options]
Registry mode pulls and runs attached as devharbour; build mode verifies this checkout.
Required options (both modes):
  --host-user NAME         Non-root Docker-host operator account name.
  --host-uid UID           Docker-host operator UID.
  --host-gid GID           Docker-host operator primary GID.
  --host-home PATH         Absolute Docker-host operator home.
  --ssh-agent-socket PATH  Existing Docker-host SSH agent socket (optional).
Other options:
  --validate-only          Validate explicit settings without prompts, secrets or Docker.
  --managed-config PATH    Private host config file; mount its directory read-write.
  --managed-name NAME      Retained registry instance (used by devharbour).
  --managed-owner ID       Config ownership label; required with --managed-name.
  --managed-fingerprint ID Desired-settings label; required with --managed-name.
  --managed-data-volume NAME
  --managed-history-volume NAME
  --restart-policy POLICY  Managed only: always, unless-stopped, on-failure or no.
  --host-name NAME         Host label shown by the dashboard (default unset).
  --workspace PATH         Workspace bind (same source and target).
  --socket PATH            Docker socket (default /var/run/docker.sock).
  --port N                 Host port (default 3000 registry, 3001 build).
  --ai-port N              OpenChamber host port (default 3002); UI password required.
  --ai-state-volume NAME   Reuse AI state after stopping its previous dashboard.
                           Defaults: devharbour_ai registry, <name>-ai build.
  --bind-address ADDR      Registry only (default 127.0.0.1).
  --origin URL             Exact external HTTP(S) origin.
  --password VALUE         Visible in process lists; prefer file or prompt.
  --password-file PATH     Read password, trim one trailing newline.
  --env-file PATH          Extend container environment (Docker syntax; repeatable).
  --brain                  Enable MCP; create/reuse /data/brain-mcp-token (mode 600).
  --brain-token-file PATH  Enable MCP with an existing Docker-host token file, mounted read-only.
  --brain-port N           MCP loopback port (default 3100); implies --brain.
  --brain-funnel           Enable PUBLIC MCP access through Tailscale LocalAPI; implies --brain.
                           Requires --tailscale-socket and tailnet Funnel permission/HTTPS.
  --brain-funnel-port N    Public HTTPS port: 443, 8443 or 10000 (default 10000).
                           Requires --brain-funnel. Must not overlap service allocation.
  --bootstrap              Enable dev-bootstrap hook (default off; omit to disable).
  --ssh-known-hosts PATH   Mount one trusted Docker-host known_hosts file read-only.
                           Dashboard/bootstrap only; never mounts private keys.
  --no-create-workspace    Skip local workspace creation.
  --non-interactive        Disable prompts; password input required.
  --local-service-dock     Isolated HTTP app hosts on Linux loopback (host networking).
  --local-allow-wildcard-bindings
                           Open all-interface service bindings in the local dock.
                           Requires --local-service-dock; original exposure stays.
  --gateway                Enable existing path service gateway.
  --gateway-host HOST      Path gateway upstream host.
  --gateway-ports SPEC     Shared service policy (port:http|https|off,...).
  --tailscale-socket PATH  Opt in to automatic HTTPS service ports.
                           Linux Docker host only; grants broad tailscaled control.
                           Uses host networking; listeners remain loopback-only.
                           Requires --origin https://node.tailnet.ts.net.
  --tailscale-ports A-B    HTTPS Serve range (default 8400-8499, max 256 ports).
  --tailscale-gateway-port N
                           Host-loopback proxy listener (default 3003).
  --tailscale-allow-wildcard-bindings
                           Proxy existing all-interface service bindings over HTTPS.
                           Requires --tailscale-socket; original HTTP exposure stays.
  --vscode-ssh-host VALUE  VS Code SSH host.
  --vscode-dev             Enable VS Code tunnels for vscode.dev (Microsoft service).
  --image REF              Registry image (default ghcr.io/axelthas/devharbour:latest).
  --build                  Build and run this checkout; never publish an image.
  --platform VALUE         Buildx platform (build only).
  --name NAME              Test container name (build only; default devharbour-local-*).
  --health-timeout SECONDS Readiness deadline (build only, default 180).
  --help, -h               Show help without required arguments.

Host SSH_AUTH_SOCK, SUDO_USER, HOSTNAME and deployment environment variables are
not launcher inputs. Pass the host identity and agent socket explicitly.
The script sets SSH_AUTH_SOCK inside the container from --ssh-agent-socket.
No private keys or SSH directories are mounted. Agent access is verified as the
operator before hooks and the server start.
HELP
}

# Parse flags and reject mode conflicts before reading secrets or touching Docker.
parse_arguments() {
  VALIDATE_ONLY=0 MANAGED_NAME='' MANAGED_OWNER='' MANAGED_FINGERPRINT=''
  MANAGED_CONFIG=''
  MANAGED_DATA_VOLUME='' MANAGED_HISTORY_VOLUME='' RESTART_POLICY=''
  MODE=registry SHOW_HELP=0
  WORKSPACE='' SOCKET='' PORT='' BIND_ADDRESS='' ORIGIN=''
  AI_PORT='' AI_STATE_VOLUME=''
  BRAIN=0 BRAIN_TOKEN_FILE='' BRAIN_PORT='' BRAIN_FUNNEL=0 BRAIN_FUNNEL_PORT=''
  PASSWORD='' PASSWORD_FILE='' HOST_USER='' HOST_UID='' HOST_GID='' HOST_HOME=''
  HOST_NAME='' SSH_AGENT_SOCKET=''
  ENV_FILES=()
  BOOTSTRAP=0 SSH_KNOWN_HOSTS='' CREATE_WORKSPACE=1 NON_INTERACTIVE=0 GATEWAY=0
  GATEWAY_HOST='' GATEWAY_PORTS='' VSCODE_SSH_HOST=''
  IMAGE='' PLATFORM='' TEST_NAME='' HEALTH_TIMEOUT=''
  TAILSCALE_SOCKET='' TAILSCALE_PORTS='' TAILSCALE_GATEWAY_PORT=''
  TAILSCALE_ALLOW_WILDCARD_BINDINGS=0 LOCAL_SERVICE_DOCK=0 VSCODE_DEV=0
  LOCAL_ALLOW_WILDCARD_BINDINGS=0
  while (( $# )); do
    case "$1" in
      --help|-h) SHOW_HELP=1; return ;;
      --managed-config|--managed-name|--managed-owner|--managed-fingerprint|--managed-data-volume|--managed-history-volume|--restart-policy|--workspace|--socket|--port|--ai-port|--ai-state-volume|--bind-address|--origin|--password|--password-file|--env-file|--host-user|--host-uid|--host-gid|--host-home|--host-name|--ssh-agent-socket|--gateway-host|--gateway-ports|--vscode-ssh-host|--image|--platform|--name|--health-timeout|--tailscale-socket|--tailscale-ports|--tailscale-gateway-port|--brain-token-file|--brain-port|--brain-funnel-port|--ssh-known-hosts)
        [[ $# -ge 2 && -n "$2" ]] || fail "$1 requires a value"
        case "$1" in
          --managed-config) MANAGED_CONFIG=$2 ;;
          --managed-name) MANAGED_NAME=$2 ;;
          --managed-owner) MANAGED_OWNER=$2 ;;
          --managed-fingerprint) MANAGED_FINGERPRINT=$2 ;;
          --managed-data-volume) MANAGED_DATA_VOLUME=$2 ;;
          --managed-history-volume) MANAGED_HISTORY_VOLUME=$2 ;;
          --restart-policy) RESTART_POLICY=$2 ;;
          --workspace) WORKSPACE=$2 ;;
          --socket) SOCKET=$2 ;;
          --port) PORT=$2 ;;
          --ai-port) AI_PORT=$2 ;;
          --ai-state-volume) AI_STATE_VOLUME=$2 ;;
          --bind-address) BIND_ADDRESS=$2 ;;
          --origin) ORIGIN=$2 ;;
          --password) PASSWORD=$2 ;;
          --password-file) PASSWORD_FILE=$2 ;;
          --env-file) ENV_FILES+=("$2") ;;
          --brain-token-file) BRAIN=1; BRAIN_TOKEN_FILE=$2 ;;
          --brain-port) BRAIN=1; BRAIN_PORT=$2 ;;
          --brain-funnel-port) BRAIN_FUNNEL_PORT=$2 ;;
          --host-user) HOST_USER=$2 ;;
          --host-uid) HOST_UID=$2 ;;
          --host-gid) HOST_GID=$2 ;;
          --host-home) HOST_HOME=$2 ;;
          --host-name) HOST_NAME=$2 ;;
          --ssh-agent-socket) SSH_AGENT_SOCKET=$2 ;;
          --ssh-known-hosts) SSH_KNOWN_HOSTS=$2 ;;
          --gateway-host) GATEWAY_HOST=$2 ;;
          --gateway-ports) GATEWAY_PORTS=$2 ;;
          --vscode-ssh-host) VSCODE_SSH_HOST=$2 ;;
          --image) IMAGE=$2 ;;
          --platform) PLATFORM=$2 ;;
          --name) TEST_NAME=$2 ;;
          --health-timeout) HEALTH_TIMEOUT=$2 ;;
          --tailscale-socket) TAILSCALE_SOCKET=$2 ;;
          --tailscale-ports) TAILSCALE_PORTS=$2 ;;
          --tailscale-gateway-port) TAILSCALE_GATEWAY_PORT=$2 ;;
        esac
        shift 2 ;;
      --validate-only) VALIDATE_ONLY=1; shift ;;
      --brain) BRAIN=1; shift ;;
      --brain-funnel) BRAIN=1; BRAIN_FUNNEL=1; shift ;;
      --bootstrap) BOOTSTRAP=1; shift ;;
      --no-bootstrap) fail '--no-bootstrap was removed; omit --bootstrap to keep bootstrap disabled' ;;
      --ssh-dir|--no-ssh-dir) fail "$1 was removed: pass --ssh-agent-socket, never a private-key directory. Use --ssh-known-hosts for trusted host keys." ;;
      --no-create-workspace) CREATE_WORKSPACE=0; shift ;;
      --non-interactive) NON_INTERACTIVE=1; shift ;;
      --gateway) GATEWAY=1; shift ;;
      --local-service-dock) LOCAL_SERVICE_DOCK=1; shift ;;
      --local-allow-wildcard-bindings) LOCAL_ALLOW_WILDCARD_BINDINGS=1; shift ;;
      --vscode-dev) VSCODE_DEV=1; shift ;;
      --tailscale-allow-wildcard-bindings) TAILSCALE_ALLOW_WILDCARD_BINDINGS=1; shift ;;
      --build) MODE=build; shift ;;
      *) fail "Unknown option: $1 (use --help)" ;;
    esac
  done
  ORIGIN="${ORIGIN%/}"
  if [[ "$MODE" == build ]]; then
    [[ -z "$IMAGE" ]] || fail '--image is registry-mode only; --build runs the locally built image'
    [[ -z "$BIND_ADDRESS" ]] || fail '--bind-address is registry-mode only; --build publishes host loopback only'
  else
    [[ -z "$PLATFORM" && -z "$TEST_NAME" && -z "$HEALTH_TIMEOUT" ]] ||
      fail '--platform, --name and --health-timeout require --build'
  fi
}

# Resolve client-side files before build mode changes directory. Never source them.
validate_env_files() {
  local index path directory
  for index in "${!ENV_FILES[@]}"; do
    path="${ENV_FILES[$index]}"
    [[ -f "$path" && -r "$path" ]] || fail 'Each --env-file must be a readable regular file'
    directory=$(cd -- "$(dirname -- "$path")" && pwd -P) ||
      fail 'Cannot resolve --env-file directory'
    ENV_FILES[$index]="$directory/$(basename -- "$path")"
  done
  # A token bind is a Docker-host path. Validate syntax without reading its secret on the client.
  if [[ -n "$BRAIN_TOKEN_FILE" ]]; then
    [[ "$BRAIN_TOKEN_FILE" == /* && "$BRAIN_TOKEN_FILE" != *,* &&
       "$BRAIN_TOKEN_FILE" != *$'\n'* && "$BRAIN_TOKEN_FILE" != *$'\r'* ]] ||
      fail '--brain-token-file must be an absolute Docker-host path without commas or newlines'
  fi
}

# Validate only the explicit source. Docker and the non-root entrypoint validate
# existence and agent connectivity on the daemon host, not the launcher client.
validate_ssh_agent() {
  # The agent is optional. Without it the container has no SSH_AUTH_SOCK, and
  # host SSH_AUTH_SOCK is still never read.
  if [[ -n "$SSH_AGENT_SOCKET" ]]; then
    [[ "$SSH_AGENT_SOCKET" =~ ^/[a-zA-Z0-9_./\ -]+$ ]] ||
      fail '--ssh-agent-socket must be an absolute Docker-host path using letters, digits, /, _, ., spaces and - only'
    case "/$SSH_AGENT_SOCKET/" in */../*|*/./*) fail '--ssh-agent-socket must not contain traversal segments' ;; esac
  elif [[ "$BOOTSTRAP" == 1 ]]; then
    fail '--bootstrap requires --ssh-agent-socket: the Dev Bootstrap installer clones over SSH'
  fi
  if [[ -n "$SSH_KNOWN_HOSTS" ]]; then
    [[ "$SSH_KNOWN_HOSTS" == /* && "$SSH_KNOWN_HOSTS" != *,* &&
       "$SSH_KNOWN_HOSTS" != *$'\n'* && "$SSH_KNOWN_HOSTS" != *$'\r'* ]] ||
      fail '--ssh-known-hosts must be an absolute Docker-host file path without commas or newlines'
  fi
}

# Accept exact origins, including bracketed IPv6, but reject paths and credentials.
valid_origin() {
  local authority port
  [[ -n "$1" ]] || return 0
  [[ "$1" =~ ^https?://([A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?|\[[A-Fa-f0-9:]+\])(:[0-9]{1,5})?$ ]] || return 1
  authority="${1#*://}"
  if [[ "$authority" =~ :([0-9]+)$ ]]; then
    port=$((10#${BASH_REMATCH[1]}))
    (( port >= 1 && port <= 65535 )) || return 1
  fi
  return 0
}

# Mirror the server's allowed web-service protocol grammar.
valid_gateway_ports() {
  local remainder="$1" entry
  [[ -n "$remainder" ]] || return 0
  while [[ -n "$remainder" ]]; do
    if [[ "$remainder" == *,* ]]; then
      entry="${remainder%%,*}"; remainder="${remainder#*,}"
      [[ -n "$remainder" ]] || return 1
    else
      entry="$remainder"; remainder=''
    fi
    entry="${entry,,}"
    [[ "$entry" =~ ^([1-9][0-9]{0,4}):(http|https|off)$ ]] || return 1
    (( 10#${BASH_REMATCH[1]} <= 65535 )) || return 1
  done
  return 0
}

# Validate a complete explicit non-root identity. Never consult passwd, id or sudo state.
resolve_identity() {
  local number
  [[ -n "$HOST_USER" && -n "$HOST_UID" && -n "$HOST_GID" && -n "$HOST_HOME" ]] ||
    fail 'Set all four --host-user, --host-uid, --host-gid and --host-home arguments; automatic identity selection is not supported'
  [[ "$HOST_USER" =~ ^[a-zA-Z_][a-zA-Z0-9_-]*$ && "$HOST_USER" != root ]] || fail 'Invalid --host-user'
  for number in "$HOST_UID" "$HOST_GID"; do
    [[ "$number" =~ ^[1-9][0-9]*$ && ${#number} -le 10 ]] ||
      fail '--host-uid and --host-gid must be positive non-root IDs'
    (( number <= 2147483647 )) || fail 'Identity IDs are out of range'
  done
  [[ "$HOST_HOME" =~ ^/[a-zA-Z0-9_./\ -]+$ ]] || fail 'Invalid absolute --host-home'
  case "$HOST_HOME/" in
    /|//|*/../*|*/./*|*//*|/app/*|/data/*|/dashboard-history/*|/dashboard-ai/*|/opt/*|/etc/*|/usr/*|/var/*|/root/*|/bin/*|/sbin/*|/dev/*|/proc/*|/sys/*|/run/*|/tmp/*)
      fail '--host-home must be a canonical dedicated non-system home path' ;;
  esac
  [[ -z "$HOST_NAME" || "$HOST_NAME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,252}$ ]] || fail 'Invalid --host-name'
  export HOST_USER HOST_UID HOST_GID HOST_HOME
}

# Detect a usable prompt terminal even when the launcher arrives through a pipe.
terminal_available() {
  [[ -t 0 ]] && return 0
  : </dev/tty 2>/dev/null
}

# Obtain secrets without echoing them or placing them in Docker's argv.
read_secrets() {
  local answer
  if [[ -z "$WORKSPACE" ]]; then
    if [[ "$MODE" == registry && "$NON_INTERACTIVE" != 1 ]]; then
      terminal_available || fail 'Workspace prompt needs a terminal; use --workspace or --non-interactive'
      read -r -p "Workspace directory [$HOST_HOME/devharbour-workspaces]: " answer </dev/tty
      WORKSPACE="${answer:-$HOST_HOME/devharbour-workspaces}"
    elif [[ "$MODE" == registry ]]; then WORKSPACE="$HOST_HOME/devharbour-workspaces"
    else WORKSPACE="$HOST_HOME/ddash-production-workspace"
    fi
  fi
  if [[ -n "$PASSWORD" && -n "$PASSWORD_FILE" ]]; then fail 'Use --password or --password-file, not both'; fi
  if [[ -z "$PASSWORD" && -n "$PASSWORD_FILE" ]]; then
    [[ -r "$PASSWORD_FILE" ]] || fail "Cannot read password file: $PASSWORD_FILE"
    IFS= read -r -d '' PASSWORD < "$PASSWORD_FILE" || true
    if [[ "$PASSWORD" == *$'\n' ]]; then PASSWORD="${PASSWORD%$'\n'}"; fi
  elif [[ -z "$PASSWORD" && "$NON_INTERACTIVE" == 1 ]]; then
    fail 'Non-interactive runs require --password or --password-file'
  elif [[ -z "$PASSWORD" ]]; then
    terminal_available || fail 'Password prompt needs a terminal; use --password, --password-file or --non-interactive'
    read -r -s -p 'Dashboard password: ' PASSWORD </dev/tty
    printf '\n' >/dev/tty
  fi
  [[ -n "$PASSWORD" ]] || fail 'The dashboard password must not be empty'
  export DASHBOARD_PASSWORD="$PASSWORD"
}

# Reject malformed bind sources, options and port policies before resource creation.
validate_options() {
  local value first last external
  SOCKET="${SOCKET:-/var/run/docker.sock}"
  for value in "$WORKSPACE" "$SOCKET" "${SSH_AGENT_SOCKET:-/unused}" "${TAILSCALE_SOCKET:-/unused}"; do
    [[ "$value" == /* && "$value" != *,* && "$value" != *$'\n'* && "$value" != *$'\r'* ]] ||
      fail 'Bind sources must be absolute Docker-host paths without commas or newlines'
  done
  if [[ "$MODE" == registry ]]; then
    IMAGE="${IMAGE:-ghcr.io/axelthas/devharbour:latest}"
    BIND_ADDRESS="${BIND_ADDRESS:-127.0.0.1}"; PORT="${PORT:-3000}"
  else PORT="${PORT:-3001}"
  fi
  [[ "$PORT" =~ ^[0-9]{1,5}$ ]] || fail '--port must be from 1 to 65535'
  PORT=$((10#$PORT))
  (( PORT >= 1 && PORT <= 65535 )) || fail '--port must be from 1 to 65535'
  AI_PORT="${AI_PORT:-3002}"
  [[ "$AI_PORT" =~ ^[0-9]{1,5}$ ]] || fail 'Invalid --ai-port'
  AI_PORT=$((10#$AI_PORT))
  (( AI_PORT >= 1 && AI_PORT <= 65535 && AI_PORT != PORT )) || fail '--ai-port must be valid and differ from --port'
  [[ -z "$AI_STATE_VOLUME" || "$AI_STATE_VOLUME" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$ ]] || fail '--ai-state-volume must be a named volume'
  [[ -z "$BIND_ADDRESS" ]] || [[ "$BIND_ADDRESS" =~ ^[]0-9A-Za-z.:_[-]{1,64}$ ]] || fail 'Invalid --bind-address'
  [[ -z "$ORIGIN" ]] || valid_origin "$ORIGIN" || fail 'Invalid --origin'
  [[ -z "$IMAGE" ]] || [[ "$IMAGE" =~ ^[a-zA-Z0-9][a-zA-Z0-9_./:@-]*$ ]] || fail 'Invalid --image'
  [[ -z "$TEST_NAME" ]] || [[ "$TEST_NAME" =~ ^[a-z0-9][a-z0-9_.-]{0,79}$ ]] || fail 'Invalid --name'
  [[ -z "$HEALTH_TIMEOUT" ]] || [[ "$HEALTH_TIMEOUT" =~ ^[1-9][0-9]{0,4}$ ]] || fail 'Invalid --health-timeout'
  for value in "$GATEWAY_HOST" "$VSCODE_SSH_HOST"; do
    [[ "$value" != *$'\n'* && "$value" != *$'\r'* ]] || fail 'Gateway and VS Code SSH values must not contain line breaks'
  done
  [[ -z "$GATEWAY_HOST" ]] || [[ "$GATEWAY_HOST" =~ ^[]0-9A-Za-z.:_[-]{1,253}$ ]] || fail 'Invalid --gateway-host'
  valid_gateway_ports "$GATEWAY_PORTS" || fail 'Invalid --gateway-ports'
  if [[ -n "$TAILSCALE_SOCKET" ]]; then
    [[ "$(uname -s)" == Linux ]] || fail 'Tailscale service origins require a Linux Docker host'
    [[ "$GATEWAY" == 0 && -z "$GATEWAY_HOST" ]] || fail 'Do not combine Tailscale origins with --gateway or --gateway-host'
    [[ "${BIND_ADDRESS:-127.0.0.1}" == 127.0.0.1 ]] || fail 'Tailscale mode keeps all listeners on loopback'
    [[ "$ORIGIN" =~ ^https://[a-z0-9.-]+\.ts\.net(:[0-9]{1,5})?$ ]] ||
      fail 'Tailscale mode requires --origin https://node.tailnet.ts.net'
    TAILSCALE_PORTS="${TAILSCALE_PORTS:-8400-8499}"
    TAILSCALE_GATEWAY_PORT="${TAILSCALE_GATEWAY_PORT:-3003}"
    [[ "$TAILSCALE_PORTS" =~ ^([1-9][0-9]{0,4})-([1-9][0-9]{0,4})$ ]] || fail 'Invalid Tailscale range (max 256 ports)'
    first=${BASH_REMATCH[1]} last=${BASH_REMATCH[2]}
    (( first <= last && last <= 65535 && last-first <= 255 )) || fail 'Invalid Tailscale range (max 256 ports)'
    [[ "$TAILSCALE_GATEWAY_PORT" =~ ^[1-9][0-9]{0,4}$ ]] || fail 'Invalid --tailscale-gateway-port'
    (( TAILSCALE_GATEWAY_PORT <= 65535 && TAILSCALE_GATEWAY_PORT != PORT )) || fail 'Gateway port must differ from --port'
    external=443
    [[ "$ORIGIN" =~ :([0-9]+)$ ]] && external=$((10#${BASH_REMATCH[1]}))
    for value in "$PORT" "$TAILSCALE_GATEWAY_PORT" "$external"; do
      (( value < first || value > last )) || fail 'Tailscale port range overlaps a dashboard or gateway listener'
    done
  else
    [[ -z "$TAILSCALE_PORTS" && -z "$TAILSCALE_GATEWAY_PORT" && "$TAILSCALE_ALLOW_WILDCARD_BINDINGS" == 0 ]] ||
      fail 'Tailscale port and binding flags require --tailscale-socket'
  fi
  [[ "$LOCAL_ALLOW_WILDCARD_BINDINGS" == 0 || "$LOCAL_SERVICE_DOCK" == 1 ]] ||
    fail '--local-allow-wildcard-bindings requires --local-service-dock'
  if [[ "$LOCAL_SERVICE_DOCK" == 1 ]]; then
    [[ "$(uname -s)" == Linux ]] || fail 'Local service dock requires a Linux Docker host'
    [[ "${BIND_ADDRESS:-127.0.0.1}" == 127.0.0.1 && -z "$ORIGIN" && -z "$TAILSCALE_SOCKET" && "$GATEWAY" == 0 && -z "$GATEWAY_HOST" ]] ||
      fail 'Local service dock requires 127.0.0.1 and cannot be combined with a proxy origin, Tailscale or the path gateway'
  fi
  validate_brain_options
  if [[ -n "$MANAGED_NAME" ]]; then
    [[ "$MODE" == registry ]] || fail 'Managed instances cannot use --build'
    for value in "$MANAGED_NAME" "$MANAGED_DATA_VOLUME" "$MANAGED_HISTORY_VOLUME"; do
      [[ "$value" =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$ ]] || fail 'Invalid managed resource name'
    done
    [[ "$MANAGED_OWNER" =~ ^[a-f0-9]{64}$ && "$MANAGED_FINGERPRINT" =~ ^[a-f0-9]{64}$ ]] || fail 'Managed labels must be SHA-256 values'
    if [[ -n "$MANAGED_CONFIG" ]]; then
      [[ "$MANAGED_CONFIG" == /* && "$MANAGED_CONFIG" != *,* && "$MANAGED_CONFIG" != *$'\n'* && "$MANAGED_CONFIG" != *$'\r'* ]] || fail 'Invalid managed config path'
    fi
    case "$RESTART_POLICY" in always|unless-stopped|on-failure|no) ;; *) fail 'Invalid managed restart policy' ;; esac
  else
    [[ -z "$MANAGED_CONFIG$MANAGED_OWNER$MANAGED_FINGERPRINT$MANAGED_DATA_VOLUME$MANAGED_HISTORY_VOLUME$RESTART_POLICY" ]] || fail 'Managed options require --managed-name'
  fi
}

# Keep private MCP publication separate from the dashboard and every HTTPS service port.
validate_brain_options() {
  [[ -z "$BRAIN_FUNNEL_PORT" || "$BRAIN_FUNNEL" == 1 ]] ||
    fail '--brain-funnel-port requires --brain-funnel'
  if [[ "$BRAIN" != 1 ]]; then return; fi
  BRAIN_PORT="${BRAIN_PORT:-3100}"
  [[ "$BRAIN_PORT" =~ ^[0-9]{1,5}$ ]] || fail 'Invalid --brain-port'
  BRAIN_PORT=$((10#$BRAIN_PORT))
  (( BRAIN_PORT >= 1 && BRAIN_PORT <= 65535 && BRAIN_PORT != PORT && BRAIN_PORT != AI_PORT &&
     BRAIN_PORT != 3000 && BRAIN_PORT != 3002 )) ||
    fail '--brain-port must be valid and differ from dashboard and AI ports'
  if [[ -n "$TAILSCALE_SOCKET" ]]; then
    (( BRAIN_PORT != TAILSCALE_GATEWAY_PORT && BRAIN_PORT != external &&
       (BRAIN_PORT < first || BRAIN_PORT > last) )) ||
      fail 'Brain MCP port overlaps Tailscale listeners or service allocation'
  fi
  if [[ "$BRAIN_FUNNEL" == 1 ]]; then
    [[ -n "$TAILSCALE_SOCKET" ]] || fail '--brain-funnel requires --tailscale-socket and --origin'
    BRAIN_FUNNEL_PORT="${BRAIN_FUNNEL_PORT:-10000}"
    case "$BRAIN_FUNNEL_PORT" in 443|8443|10000) ;; *) fail 'Funnel port must be 443, 8443 or 10000' ;; esac
    (( BRAIN_FUNNEL_PORT != PORT && BRAIN_FUNNEL_PORT != AI_PORT && BRAIN_FUNNEL_PORT != BRAIN_PORT &&
       BRAIN_FUNNEL_PORT != TAILSCALE_GATEWAY_PORT && BRAIN_FUNNEL_PORT != external &&
       (BRAIN_FUNNEL_PORT < first || BRAIN_FUNNEL_PORT > last) )) ||
      fail 'Brain Funnel port overlaps dashboard, MCP or service allocation'
  fi
}

# Verify the daemon and Linux networking contract before pulling or building.
check_daemon() {
  docker info >/dev/null 2>&1 || fail 'Cannot access the Docker daemon; check --socket'
  if [[ "$LOCAL_SERVICE_DOCK" == 1 ]]; then
    [[ "$(docker info --format '{{.OSType}}')" == linux ]] || fail 'Local service dock requires a native Linux Docker daemon'
  fi
  if [[ -n "$TAILSCALE_SOCKET" ]]; then
    [[ "$(docker info --format '{{.OSType}}')" == linux ]] || fail 'Tailscale mode requires a native Linux Docker daemon'
    echo 'Tailscale mode uses host networking and grants broad host tailscaled control.'
  fi
}

# Prepare registry mode without inspecting or replacing any running container.
prepare_registry() { check_daemon; }

# Resolve source provenance and refuse an existing test container name.
prepare_checkout() {
  local script_dir
  [[ -n "${BASH_SOURCE[0]:-}" ]] || fail 'Build mode must run from a checkout file'
  script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
  REPO_ROOT=$(git -C "$script_dir" rev-parse --show-toplevel 2>/dev/null) || fail 'Build mode requires a git checkout'
  cd -- "$REPO_ROOT"
  [[ -f Dockerfile ]] || fail "No Dockerfile at checkout root: $REPO_ROOT"
  REVISION=$(git rev-parse HEAD)
  BRANCH=$(git symbolic-ref --quiet --short HEAD || printf 'detached HEAD')
  DIRTY=false
  [[ -z "$(git status --porcelain --untracked-files=normal)" ]] || DIRTY=true
  HEALTH_TIMEOUT="${HEALTH_TIMEOUT:-180}"
  TEST_NAME="${TEST_NAME:-devharbour-local-${REVISION:0:12}-$(date +%s)-$$}"
  IMAGE="devcontainer-dashboard:$TEST_NAME"
  check_daemon
  docker buildx version >/dev/null || fail 'Docker Buildx is required'
  if docker container inspect "$TEST_NAME" >/dev/null 2>&1; then fail "Container already exists: $TEST_NAME"; fi
}

# Print the volume name to use: the old name only when it exists and the new name does not.
# Installations before the rename to devharbour_* keep their data this way.
default_volume() {
  local new=$1 old=$2
  if ! docker volume inspect "$new" >/dev/null 2>&1 && docker volume inspect "$old" >/dev/null 2>&1; then
    printf '%s\n' "$old"
  else
    printf '%s\n' "$new"
  fi
}

# Preserve argv boundaries and never put the password value in Docker's argument list.
prepare_arguments() {
  local path
  if [[ "$CREATE_WORKSPACE" == 1 ]]; then mkdir -p -- "$WORKSPACE"; fi
  if [[ -z "$AI_STATE_VOLUME" ]]; then
    if [[ "$MODE" == build ]]; then AI_STATE_VOLUME="$TEST_NAME-ai"; else AI_STATE_VOLUME=$(default_volume devharbour_ai dashboard_ai); fi
  fi
  ARGS=()
  for path in "${ENV_FILES[@]}"; do ARGS+=(--env-file "$path"); done
  # Docker applies explicit --env entries after env files, preserving launcher inputs.
  ARGS+=(--env DASHBOARD_PASSWORD --env HOST_USER --env HOST_UID --env HOST_GID --env HOST_HOME
    --env "LOCAL_SERVICE_DOCK=$LOCAL_SERVICE_DOCK"
    --env "LOCAL_ALLOW_WILDCARD_BINDINGS=$LOCAL_ALLOW_WILDCARD_BINDINGS"
    --env "TAILSCALE_ALLOW_WILDCARD_BINDINGS=$TAILSCALE_ALLOW_WILDCARD_BINDINGS"
    --env "WORKSPACE_ROOT=$WORKSPACE" --env "HOST_HOSTNAME=$HOST_NAME"
    --env AI_ENABLED=1 --env "AI_PUBLIC_PORT=$AI_PORT"
    --mount "type=volume,source=$AI_STATE_VOLUME,target=/dashboard-ai"
    --mount "type=bind,source=$WORKSPACE,target=$WORKSPACE"
    --mount "type=bind,source=$SOCKET,target=/var/run/docker.sock")
  # Mount the directory at its host path so atomic config renames remain visible.
  # An explicit empty value prevents env files from enabling Settings accidentally.
  ARGS+=(--env "DEVHARBOUR_CONFIG=$MANAGED_CONFIG")
  if [[ -n "$MANAGED_CONFIG" ]]; then
    ARGS+=(--mount "type=bind,source=${MANAGED_CONFIG%/*},target=${MANAGED_CONFIG%/*}")
  fi
  # Managed registry publication always targets container port 3000.
  # Tailscale host-network mode appends its explicit PORT override below.
  if [[ -n "$MANAGED_NAME" ]]; then ARGS+=(--env PORT=3000); fi
  [[ -z "$ORIGIN" ]] || ARGS+=(--env "ORIGIN=$ORIGIN")
  if [[ "$GATEWAY" == 1 ]]; then ARGS+=(--env "SERVICE_PROXY_ENABLED=1"); fi
  [[ -z "$GATEWAY_HOST" ]] || ARGS+=(--env "SERVICE_PROXY_HOST=$GATEWAY_HOST")
  [[ -z "$GATEWAY_PORTS" ]] || ARGS+=(--env "SERVICE_PROXY_PORTS=$GATEWAY_PORTS")
  [[ -z "$VSCODE_SSH_HOST" ]] || ARGS+=(--env "VSCODE_SSH_HOST=$VSCODE_SSH_HOST")
  # The setting only enables. An env file that sets the variable stays valid.
  [[ "$VSCODE_DEV" == 0 ]] || ARGS+=(--env VSCODE_DEV_ENABLED=1)
  if [[ -n "$TAILSCALE_SOCKET" ]]; then
    ARGS+=(--network host --env "PORT=$PORT" --env SERVICE_PROXY_ENABLED=1
      --env TAILSCALE_SOCKET=/var/run/tailscale/tailscaled.sock
      --env "TAILSCALE_SERVE_PORTS=$TAILSCALE_PORTS"
      --env "TAILSCALE_GATEWAY_PORT=$TAILSCALE_GATEWAY_PORT"
      --mount "type=bind,source=$TAILSCALE_SOCKET,target=/var/run/tailscale/tailscaled.sock")
    PUBLICATION=()
  elif [[ "$LOCAL_SERVICE_DOCK" == 1 ]]; then
    ARGS+=(--network host --env "PORT=$PORT")
    PUBLICATION=()
  elif [[ "$MODE" == build ]]; then PUBLICATION=(--publish "127.0.0.1:$PORT:3000" --publish "127.0.0.1:$AI_PORT:3002")
  else PUBLICATION=(--publish "$BIND_ADDRESS:$PORT:3000" --publish "$BIND_ADDRESS:$AI_PORT:3002")
  fi
  if [[ "$BRAIN" == 1 ]]; then
    # Explicit flags win over old env-file settings, including PUBLIC_URL and token values.
    ARGS+=(--env BRAIN_MCP_ENABLED=1 --env BRAIN_MCP_TOKEN= --env BRAIN_MCP_PUBLIC_URL=
      --env "BRAIN_MCP_PORT=$BRAIN_PORT" --env "BRAIN_MCP_FUNNEL=$BRAIN_FUNNEL"
      --env "BRAIN_MCP_FUNNEL_PORT=${BRAIN_FUNNEL_PORT:-10000}"
      --env "BRAIN_MCP_PUBLIC_SCREENSHOTS=${BRAIN_MCP_PUBLIC_SCREENSHOTS:-0}")
    if [[ -n "$BRAIN_TOKEN_FILE" ]]; then
      ARGS+=(--env BRAIN_MCP_TOKEN_FILE=/run/brain-mcp-token
        --mount "type=bind,source=$BRAIN_TOKEN_FILE,target=/run/brain-mcp-token,readonly")
    else ARGS+=(--env BRAIN_MCP_TOKEN_FILE=)
    fi
    if [[ -z "$TAILSCALE_SOCKET" && "$LOCAL_SERVICE_DOCK" == 0 ]]; then
      PUBLICATION+=(--publish "127.0.0.1:$BRAIN_PORT:$BRAIN_PORT")
    fi
  fi
  # The standard SSH environment exists only inside the container. Its value is
  # generated from the explicit flag, never inherited from the launcher host.
  ARGS+=(--env "DEVHARBOUR_KNOWN_HOSTS=${SSH_KNOWN_HOSTS:+1}")
  if [[ -n "$SSH_AGENT_SOCKET" ]]; then
    ARGS+=(--env "SSH_AUTH_SOCK=$SSH_AGENT_SOCKET"
      --mount "type=bind,source=$SSH_AGENT_SOCKET,target=$SSH_AGENT_SOCKET,readonly")
  fi
  if [[ -n "$SSH_KNOWN_HOSTS" ]]; then
    ARGS+=(--mount "type=bind,source=$SSH_KNOWN_HOSTS,target=/etc/ssh/ssh_known_hosts,readonly")
  fi
  HOOK=()
  if [[ "$BOOTSTRAP" == 1 ]]; then HOOK=(dev-bootstrap); fi
  if [[ "$MODE" == build ]]; then
    BUILD_ARGS=(--load --progress=plain --tag "$IMAGE"
      --label "org.opencontainers.image.revision=$REVISION"
      --label "devcontainer-dashboard.local-changes=$DIRTY")
    if [[ -n "$PLATFORM" ]]; then BUILD_ARGS+=(--platform "$PLATFORM"); ARGS+=(--platform "$PLATFORM"); fi
  fi
}

# Print provenance and trust boundaries, never secrets.
print_plan() {
  # The devharbour command reports a managed start itself.
  if [[ -n "$MANAGED_NAME" ]]; then return; fi
  if [[ "$MODE" == build ]]; then printf 'Source: %s at %s (local changes: %s)\n' "$BRANCH" "$REVISION" "$DIRTY"; fi
  printf 'Operator: %s (%s:%s), home %s\n' "$HOST_USER" "$HOST_UID" "$HOST_GID" "$HOST_HOME"
  printf 'dev-bootstrap: %s (1=enabled, 0=disabled)\n' "$BOOTSTRAP"
  printf 'Retained AI volume: %s (reuse with --ai-state-volume after stopping its old instance)\n' "$AI_STATE_VOLUME"
  echo 'OpenChamber password: docker exec <container> cat /dashboard-ai/ui-password'
  echo 'All bind sources must exist on the Docker host. Private SSH keys are not mounted.'
  echo 'SSH agent access permits authentication while connected, even through a read-only socket bind.'
  if [[ "$BRAIN" == 1 ]]; then
    printf 'Brain MCP: host loopback port %s. Grant containers in the dashboard.\n' "$BRAIN_PORT"
    if [[ -z "$BRAIN_TOKEN_FILE" ]]; then
      echo 'Brain token: docker exec <container> cat /data/brain-mcp-token'
      echo 'The token persists in the data volume. Reuse that volume to keep the connection credential.'
    else echo 'Brain token: supplied read-only file; it must be readable by the container operator.'
    fi
    if [[ "$BRAIN_FUNNEL" == 1 ]]; then
      printf 'WARNING: Brain MCP will be PUBLIC through Tailscale Funnel on HTTPS port %s.\n' "$BRAIN_FUNNEL_PORT"
      echo 'Startup creates only the MCP route through LocalAPI; it never enables Funnel on the dashboard.'
    fi
  fi
  if [[ "$TAILSCALE_ALLOW_WILDCARD_BINDINGS" == 1 ]]; then
    echo 'WARNING: HTTPS proxying does not close existing all-interface service ports.'
    echo 'Their original HTTP/HTTPS endpoints remain accessible subject to host firewall rules.'
  fi
}

# Pull and run attached; keep data/history volumes after Ctrl+C.
run_registry() {
  local data history
  data=$(default_volume devharbour_data dashboard_data)
  history=$(default_volume devharbour_history ddash_zsh_data)
  docker pull "$IMAGE"
  printf 'Dashboard address: http://%s:%s\n' "$BIND_ADDRESS" "$PORT"
  echo "Ctrl+C stops the container; the $data and $history volumes persist."
  exec docker run --rm "${ARGS[@]}" "${PUBLICATION[@]}" \
    --volume "$data:/data" --volume "$history:/dashboard-history" \
    --name devharbour "$IMAGE" "${HOOK[@]}"
}

# Start one retained instance using the same mounts, environment and publication.
# The CLI owns reuse/replacement decisions; this path refuses an existing name.
run_managed() {
  if docker container inspect "$MANAGED_NAME" >/dev/null 2>&1; then
    fail 'Managed container already exists; use devharbour to review its state'
  fi
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then docker pull "$IMAGE"; fi
  docker run --detach --restart "$RESTART_POLICY" "${ARGS[@]}" "${PUBLICATION[@]}" \
    --label "devharbour.config-owner=$MANAGED_OWNER" \
    --label "devharbour.config-fingerprint=$MANAGED_FINGERPRINT" \
    --volume "$MANAGED_DATA_VOLUME:/data" --volume "$MANAGED_HISTORY_VOLUME:/dashboard-history" \
    --name "$MANAGED_NAME" "$IMAGE" "${HOOK[@]}" >/dev/null
}

# Build a disposable instance and retain its resources on success or failure.
run_build() {
  printf 'Test container name: %s\nImage: %s\n' "$TEST_NAME" "$IMAGE"
  if [[ -f integrations/artifact-runner/Dockerfile ]]; then
    local runner="devharbour-app-runner-local:$TEST_NAME"
    local -a runner_args=(--load --progress=plain --tag "$runner")
    if [[ -n "$PLATFORM" ]]; then runner_args+=(--platform "$PLATFORM"); fi
    docker buildx build "${runner_args[@]}" integrations/artifact-runner
    BUILD_ARGS+=(--build-arg "DEVHARBOUR_APP_RUNNER_IMAGE=$runner")
  fi
  docker buildx build "${BUILD_ARGS[@]}" .
  docker run --detach "${ARGS[@]}" "${PUBLICATION[@]}" \
    --volume "$TEST_NAME-data:/data" --volume "$TEST_NAME-zsh:/dashboard-history" \
    --name "$TEST_NAME" "$IMAGE" "${HOOK[@]}" || fail 'Container creation failed; check daemon-host paths and port availability'
  printf 'Retained volumes: %s-data %s-zsh %s\n' "$TEST_NAME" "$TEST_NAME" "$AI_STATE_VOLUME"
  printf 'Logs: docker logs -f %s\nStop: docker stop %s\nResume: docker start %s\n' "$TEST_NAME" "$TEST_NAME" "$TEST_NAME"
  wait_for_readiness
}

# Verify the actual server port inside either bridge or host-network mode.
verify_http() {
  docker exec "$TEST_NAME" node -e '
    const http = require("node:http");
    const check = (path, expected) => new Promise((resolve, reject) => {
      const r = http.get({host:"127.0.0.1",port:Number(process.env.PORT||3000),path}, s => {
        s.resume(); s.statusCode === expected ? resolve() : reject(new Error(path+": "+s.statusCode));
      });
      r.setTimeout(3000, () => r.destroy(new Error("HTTP timeout")));
      r.on("error", reject);
    });
    Promise.all([check("/healthz",200),check("/api/containers",401)])
      .catch(e => { console.error(e.message); process.exitCode = 1; });
  '
}

# Check health until a monotonic Bash elapsed-time deadline.
wait_for_readiness() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT)) state health
  while (( SECONDS < deadline )); do
    state=$(docker inspect --format '{{.State.Status}}' "$TEST_NAME")
    health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$TEST_NAME")
    [[ "$state" == running ]] || break
    if [[ "$health" == healthy ]]; then
      verify_http || fail 'HTTP checks failed; container and volumes retained for inspection'
      printf 'Ready: http://127.0.0.1:%s\n' "$PORT"
      [[ -z "$ORIGIN" ]] || printf 'External origin: %s\n' "$ORIGIN"
      echo 'Log in and verify terminal output. Nothing was published.'
      return
    fi
    [[ "$health" != none && "$health" != unhealthy ]] || break
    sleep 2
  done
  docker logs "$TEST_NAME" >&2 || true
  docker inspect --format '{{json .State.Health}}' "$TEST_NAME" >&2 || true
  fail 'Application did not become healthy; container and volumes retained for inspection'
}

# Run phases in order and stop at the first failed precondition.
main() {
  parse_arguments "$@"
  if [[ "$SHOW_HELP" == 1 ]]; then usage; return; fi
  validate_env_files
  resolve_identity
  # Validation-only callers provide a workspace and need no password or daemon.
  if [[ "$VALIDATE_ONLY" != 1 ]]; then read_secrets; fi
  validate_options
  validate_ssh_agent
  if [[ "$VALIDATE_ONLY" == 1 ]]; then return; fi
  if [[ "$MODE" == build ]]; then prepare_checkout; else prepare_registry; fi
  prepare_arguments
  print_plan
  if [[ "$MODE" == build ]]; then run_build
  elif [[ -n "$MANAGED_NAME" ]]; then run_managed
  else run_registry; fi
}
main "$@"
