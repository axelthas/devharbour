#!/usr/bin/env python3
"""DevHarbour host command: control one DevHarbour instance and select its version.

Python 3.9+, Linux, standard library only. Settings live in the JSON configuration
file and are changed in DevHarbour Settings, not with command options. Bash remains
authoritative for launch validation and Docker launch arguments. Configuration is
data, never executable input.
"""
import argparse
import contextlib
import fcntl
import hashlib
import json
import os
from pathlib import Path
import pwd
import re
import secrets
import socket
import struct
import stat
import subprocess
import sys
import tempfile
import time

ROOT = Path(__file__).resolve().parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))
from devharbour_schema import PROPERTIES, validate as validate_schema
STRINGS = {k for k, v in PROPERTIES.items() if v['type'] == 'string'}
NUMBERS = {k for k, v in PROPERTIES.items() if v['type'] == 'integer'}
BOOLEANS = {k for k, v in PROPERTIES.items() if v['type'] == 'boolean'}
LOCAL_PATHS = {'password-file', 'source-checkout'}
HOST_PATHS = {'workspace', 'socket', 'host-home', 'ssh-agent-socket', 'ssh-known-hosts', 'tailscale-socket', 'brain-token-file'}
# The SSH agent is optional: DevHarbour starts without it, and Git over SSH is then unavailable.
REQUIRED = {'host-user', 'host-uid', 'host-gid', 'host-home', 'password-file'}
DEFAULTS = {'socket': '/var/run/docker.sock', 'port': 3000,
            'bind-address': '127.0.0.1', 'image': 'ghcr.io/axelthas/devharbour:latest'}
DEFAULT_WORKSPACE_NAME = 'devharbour-workspaces'
IMAGE_REPOSITORY = DEFAULTS['image'].rsplit(':', 1)[0]
COMMANDS = ['run', 'start', 'stop', 'restart', 'status', 'logs', 'open', 'use', 'update', 'reset-password']
LABEL_OWNER = 'devharbour.config-owner'
LABEL_FINGERPRINT = 'devharbour.config-fingerprint'
SETUP_CODE_SECONDS = 86400


class CliError(Exception):
    """An operator-facing error that must not include credentials."""


class SafeParser(argparse.ArgumentParser):
    """Do not echo arbitrary argument values in parse errors."""

    def error(self, message):
        """Replace argparse's value-bearing diagnostics with safe guidance."""
        raise CliError('Invalid command arguments; run devharbour --help')


def image_labels(image):
    """Read the labels of a local image; an absent image or an unreadable answer gives none."""
    try:
        result = run(['docker', 'image', 'inspect', '--format', '{{json .Config.Labels}}', image], capture=True, check=False)
        labels = json.loads(result.stdout) if result.returncode == 0 else None
    except (CliError, ValueError):
        # Docker is absent or the answer is not JSON.
        labels = None
    return labels if isinstance(labels, dict) else {}


def version_label(config):
    """Describe the selected DevHarbour version for the banner.

    A source build gives the ref and the commit of the last build, for example
    `main (0aa5eafeafed)`. A published image gives its tag, the released version
    when the tag does not state it, and the commit, for example
    `latest 2.0.0 (0aa5eafeafed)`. The version and commit come from the labels of
    the image on this host; without the image only the tag is known.
    """
    source = config.get('source', {})
    if source.get('mode') == 'build':
        revision = str(source.get('revision', ''))[:12]
        return str(source.get('ref', 'main')) + (' (' + revision + ')' if revision else '')
    image = str(config['settings'].get('image', DEFAULTS['image']))
    prefix = IMAGE_REPOSITORY + ':'
    name = image[len(prefix):] if image.startswith(prefix) else image
    labels = image_labels(image)
    version = str(labels.get('org.opencontainers.image.version', ''))
    revision = str(labels.get('org.opencontainers.image.revision', ''))[:12]
    # Only the DevHarbour repository sets the version label to a DevHarbour release.
    if image.startswith(prefix) and version and version != name.lstrip('v'):
        name += ' ' + version
    return name + (' (' + revision + ')' if revision else '')


def print_version(config_path):
    """Print the banner version text and the revision of this command.

    The command needs no configuration and no Docker: without a readable
    configuration it describes the default image.
    """
    try:
        config = load_config(Path(os.path.abspath(config_path)))[1]
    except (CliError, OSError, ValueError):
        config = {'settings': {}}
    installed = (ROOT / 'VERSION').read_text().strip() if (ROOT / 'VERSION').is_file() else 'checkout'
    print('DevHarbour ' + version_label(config))
    print('Command revision: ' + installed)


def parser():
    """Build the grammar: lifecycle commands, version selection and approvals. No settings."""
    result = SafeParser(prog='devharbour', description='Control DevHarbour and select its version. Change settings in DevHarbour Settings.', allow_abbrev=False)
    # apply is the internal command of the Settings worker; it is the same as start.
    result.add_argument('command', nargs='?', default='run', choices=COMMANDS + ['apply'], metavar='{start,stop,restart,status,logs,open,use,update,reset-password}')
    result.add_argument('target', nargs='?', help='With use: a published version, for example latest or v1.4.2')
    result.add_argument('--version', action='store_true', help='Show the selected DevHarbour version and the revision of this command')
    result.add_argument('--config', default=str(Path(os.environ.get('XDG_CONFIG_HOME', str(Path.home() / '.config'))) / 'devharbour/config.json'), help='Configuration file of this instance')
    result.add_argument('--branch', default=argparse.SUPPRESS, metavar='REF', help='With use: build and run a source branch, tag or commit')
    result.add_argument('--rebuild', action='store_true', help='Build the selected source again')
    result.add_argument('--non-interactive', action='store_true', help='Never ask; refuse what needs approval')
    result.add_argument('--replace', action='store_true', help='Approve replacement of the container of this configuration; volumes stay')
    result.add_argument('--adopt', action='store_true', help='Approve reuse of reviewed legacy resources; container adoption also requires --replace')
    result.add_argument('--allow-exposure', action='store_true', help='Approve newly enabled remote access, Tailscale or public MCP access')
    return result


def private_directory(path):
    """Create a private owned directory; never chmod an existing host directory."""
    path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise CliError('Config directory must be owned by you, not a symlink, and mode 0700: ' + str(path))


def check_private(path):
    """Reject symlinks, non-regular files and files accessible to another user."""
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise CliError('Expected an owned regular file with mode 0600: ' + str(path))


def read_json(path):
    """Load JSON without echoing untrusted file content in diagnostics."""
    check_private(path)
    try:
        return json.loads(path.read_text())
    except (ValueError, UnicodeError):
        raise CliError('Invalid JSON: ' + str(path)) from None


def atomic_json(path, value):
    """Sync and atomically publish a private JSON file."""
    if path.exists() or path.is_symlink():
        check_private(path)
    fd, temporary = tempfile.mkstemp(prefix='.' + path.name, dir=path.parent)
    try:
        with os.fdopen(fd, 'w') as stream:
            json.dump(value, stream, indent=2, sort_keys=True)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


@contextlib.contextmanager
def config_lock(path, *, shared=False, timeout=0):
    """Serialize this config's read/modify/write and lifecycle operations."""
    private_directory(path.parent)
    lock = path.with_name(path.name + '.lock')
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        check_private(lock)
        deadline = time.monotonic() + timeout
        while True:
            try:
                fcntl.flock(fd, (fcntl.LOCK_SH if shared else fcntl.LOCK_EX) | fcntl.LOCK_NB)
                break
            except BlockingIOError:
                if time.monotonic() >= deadline:
                    raise CliError('Another devharbour command is using this config') from None
                time.sleep(min(0.025, max(0, deadline - time.monotonic())))
        yield
    finally:
        os.close(fd)


def run(arguments, *, capture=False, check=True):
    """Execute literal argv without including sensitive captured diagnostics in errors."""
    try:
        result = subprocess.run(arguments, text=True, stdout=subprocess.PIPE if capture else None,
                                stderr=subprocess.PIPE if capture else None, check=False)
    except OSError:
        raise CliError('Cannot execute ' + str(arguments[0]) + '; check the documented prerequisites') from None
    if check and result.returncode:
        raise CliError('Command failed: ' + str(arguments[0]) + '; check Docker access, host paths and launcher diagnostics')
    return result


def confirm(message, args):
    """Require an explicit affirmative answer, never a default yes."""
    if args.non_interactive or not sys.stdin.isatty():
        raise CliError('Not approved; no deployment changes made')
    if input(message + ' [y/N] ').strip().lower() not in {'y', 'yes'}:
        raise CliError('Not approved; no deployment changes made')


def validate_types(settings):
    """Reject unknown keys, wrong JSON types and control characters before argv construction."""
    for key, value in settings.items():
        valid = (key in STRINGS and isinstance(value, str) and bool(value)) or (key in NUMBERS and type(value) is int) or (key in BOOLEANS and type(value) is bool) or (key == 'env-file' and isinstance(value, list) and all(isinstance(v, str) and v for v in value))
        if not valid:
            raise CliError('Unknown setting or invalid type: ' + str(key))
        try:
            validate_schema(value, PROPERTIES[key], key)
        except ValueError:
            raise CliError('Invalid setting: ' + key) from None
        strings = value if isinstance(value, list) else [value] if isinstance(value, str) else []
        if any(any(ord(char) < 32 for char in item) for item in strings):
            raise CliError('Control characters are not allowed in ' + key)


def load_config(path):
    """Read and validate the saved configuration. Return (saved, working copy).

    A missing file gives (None, defaults).
    """
    old = read_json(path) if path.exists() or path.is_symlink() else None
    if old is None and (path.exists() or path.is_symlink()):
        raise CliError('Unsupported config schema: null is not a configuration')
    config = json.loads(json.dumps(old)) if old is not None else {'schemaVersion': 1, 'instanceName': 'devharbour', 'restartPolicy': 'always', 'settings': {}}
    if not isinstance(config, dict) or not {'schemaVersion', 'instanceName', 'restartPolicy', 'settings'} <= set(config) or set(config) - {'schemaVersion', 'instanceName', 'restartPolicy', 'settings', 'source'} or type(config.get('schemaVersion')) is not int or config['schemaVersion'] != 1 or not isinstance(config['settings'], dict):
        raise CliError('Unsupported config schema; expected schemaVersion 1 with instanceName, restartPolicy and settings')
    if 'source' in config:
        from devharbour_source import validate_source
        validate_source(config['source'])
    validate_types(config['settings'])
    return old, config


def select_version(config, args):
    """Apply `use <version>`, `use --branch <ref>` or `update` to the configuration.

    `update` selects the newest version of the same kind: the `latest` published
    image, or the newest commit of the selected source ref. A full image reference
    of another repository stays as it is; `update` pulls it again.
    """
    from devharbour_source import validate_source
    branch = getattr(args, 'branch', None)
    if args.command == 'update':
        if args.target is not None or branch is not None:
            raise CliError('update takes no version. Select a version with: devharbour use <version>')
        if config.get('source', {}).get('mode') == 'build':
            # Without the pinned revision and checkout, the build fetches the ref again.
            config['source'] = {'mode': 'build', 'ref': config['source'].get('ref', 'main')}
            validate_source(config['source'])
        elif str(config['settings'].get('image', '')).startswith(IMAGE_REPOSITORY + ':'):
            config['settings']['image'] = IMAGE_REPOSITORY + ':latest'
        return
    if args.command != 'use':
        if args.target is not None or branch is not None:
            raise CliError('A version or --branch belongs to the use command: devharbour use <version>')
        return
    if (args.target is None) == (branch is None):
        raise CliError('Give one of: devharbour use <version>, or devharbour use --branch <ref>')
    if branch is not None:
        config['source'] = {'mode': 'build', 'ref': branch}
    else:
        full = '/' in args.target
        if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9_.:/@-]{0,254}' if full else r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}', args.target):
            raise CliError('Invalid version. Use a tag such as latest or v1.4.2, or a full image reference.')
        if 'source' in config:
            config['source'] = {'mode': 'published'}
        config['settings']['image'] = args.target if full else IMAGE_REPOSITORY + ':' + args.target
    validate_source(config['source']) if 'source' in config else None


def pending_changes(config, path, owner):
    """Report whether the owned container does not run the saved settings."""
    container = inspect(config['instanceName'])
    if not container or (container.get('Config', {}).get('Labels') or {}).get(LABEL_OWNER) != owner:
        return False
    state_path = path.with_name(path.name + '.state.json')
    try:
        settings = normalized(config, path.parent)
        return not deployed(container, desired_fingerprint(config, settings), read_json(state_path) if state_path.exists() else None)
    except OSError:
        return False


def agent_candidates(uid, home, runtime_roots=None):
    """Enumerate stable provider paths, never session environment or /tmp/ssh-* sockets."""
    roots = runtime_roots if runtime_roots is not None else [Path('/run/user') / str(uid), Path('/var/run/user') / str(uid)]
    suffixes = ['gcr/ssh', 'openssh_agent', 'ssh-agent.socket', 'ssh-agent', 'keyring/ssh', 'gnupg/S.gpg-agent.ssh']
    paths = [Path(root) / suffix for root in roots for suffix in suffixes]
    paths.extend([Path(home) / '.ssh/agent.sock', Path(home) / '.gnupg/S.gpg-agent.ssh'])
    return paths, [Path(root).resolve() for root in roots] + [Path(home).resolve()]


def agent_process(pid):
    """Identify the kernel peer, not inherited environment values or command arguments.

    OpenSSH agents are deliberately non-dumpable on Linux, which can deny even
    their owner access to /proc/PID/exe. The kernel comm name remains readable.
    Socket ownership, peer UID and the SSH identities protocol are checked too.
    This identifies a provider, not an attestation against malicious same-UID code.
    """
    try:
        return Path(os.readlink('/proc/' + str(pid) + '/exe')).name
    except OSError:
        try:
            name = Path('/proc/' + str(pid) + '/comm').read_text().strip()
            return 'gnome-keyring-daemon' if name == 'gnome-keyring-d' else name
        except OSError:
            return None


def receive_exact(connection, size):
    """Read a bounded agent frame, rejecting disconnects and stalled peers."""
    result = bytearray()
    while len(result) < size:
        block = connection.recv(size - len(result))
        if not block:
            raise ValueError('Agent disconnected')
        result.extend(block)
    return bytes(result)


def probe_host_agent(path, uid, trusted_roots):
    """Check path/peer ownership, provider identity and read-only SSH identities protocol.

    This never requests a signature, loads keys, chmods a socket or starts a new
    agent process. Connecting an existing systemd socket may activate its existing
    configured host-agent service. That is not creation of a replacement agent.
    """
    try:
        canonical = Path(path).resolve(strict=True)
        if not any(canonical.is_relative_to(root) for root in trusted_roots):
            return None, 'outside the selected host user paths'
        info = canonical.stat()
        if not stat.S_ISSOCK(info.st_mode) or info.st_uid != uid:
            return None, 'not a socket owned by the selected host user'
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as connection:
            connection.settimeout(0.5)
            connection.connect(str(canonical))
            pid, peer_uid, _ = struct.unpack('3i', connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, struct.calcsize('3i')))
            if peer_uid != uid:
                return None, 'peer belongs to another user'
            provider = agent_process(pid)
            allowed = {'ssh-agent', 'gcr-ssh-agent', 'gpg-agent', 'gnome-keyring-daemon'}
            # A systemd-owned listening socket can be inherited by its agent.
            systemd_path = any(canonical == (root / suffix).resolve() for root in trusted_roots[:2] for suffix in ['gcr/ssh', 'openssh_agent', 'ssh-agent.socket', 'gnupg/S.gpg-agent.ssh'])
            if provider not in allowed and not (provider == 'systemd' and systemd_path):
                return None, 'peer is not an identified host agent (SSH forwarding is not selected)'
            connection.sendall(struct.pack('>I', 1) + bytes([11]))
            length = struct.unpack('>I', receive_exact(connection, 4))[0]
            if not 5 <= length <= 262144:
                return None, 'invalid agent response length'
            reply = receive_exact(connection, length)
            if reply[0] != 12:
                return None, 'peer did not return SSH agent identities'
            count = struct.unpack('>I', reply[1:5])[0]
            offset = 5
            for _ in range(count):
                for _ in range(2):
                    if offset + 4 > length:
                        return None, 'incomplete identity response'
                    size = struct.unpack('>I', reply[offset:offset + 4])[0]
                    offset += 4 + size
                    if offset > length:
                        return None, 'incomplete identity response'
            if offset != length:
                return None, 'unexpected identity response data'
            return {'path': str(canonical), 'provider': provider, 'identities': count}, None
    except (OSError, ValueError, RuntimeError, struct.error):
        return None, 'socket missing, stale, inaccessible or not responding'


def discover_host_agents(uid, home, runtime_roots=None):
    """Return verified, canonical, deduplicated candidates for this host's operator."""
    paths, roots = agent_candidates(uid, home, runtime_roots)
    found, checked, rejected = [], set(), []
    if uid != os.getuid():
        return [], 'Cannot inspect another host user safely; enter its host socket explicitly.'
    for path in paths:
        try:
            canonical = str(path.resolve())
        except (OSError, RuntimeError):
            continue
        if canonical in checked:
            continue
        checked.add(canonical)
        candidate, reason = probe_host_agent(path, uid, roots)
        if candidate:
            found.append(candidate)
        elif path.exists() or path.is_symlink():
            rejected.append(str(path) + ': ' + reason)
    return found, '; '.join(rejected) if rejected and not found else None


def mode_defaults(settings):
    """Name the settings that are on by default in the access mode of these settings.

    Tailscale access allows services on all interfaces. Plain local access on 127.0.0.1,
    without a proxy origin or the path gateway, uses local app viewing, and local app
    viewing allows services on all interfaces unless it is off. The Settings page
    shows the same rule: see src/lib/settings/modeDefaults.ts.
    """
    if settings.get('tailscale-socket'):
        return ['tailscale-allow-wildcard-bindings']
    local = settings.get('bind-address') == '127.0.0.1' and not any(settings.get(key) for key in ('origin', 'gateway', 'gateway-host'))
    if not local:
        return []
    dock_off = settings.get('local-service-dock') is False
    return ['local-service-dock'] + ([] if dock_off else ['local-allow-wildcard-bindings'])


def normalized(config, directory):
    """Resolve defaults and paths while retaining explicit host/client boundaries."""
    settings = {**DEFAULTS, **config['settings']}
    # Keep the saved key readable for upgrades but never pass it to the launcher.
    settings.pop('ai-port', None)
    implied_brain = 'brain-port' in settings or 'brain-token-file' in settings or settings.get('brain-funnel')
    if implied_brain and settings.get('brain') is False:
        raise CliError('brain=false conflicts with Brain enablement options; use --clear brain to disable all Brain settings')
    if implied_brain:
        settings['brain'] = True
    settings.setdefault('workspace', settings.get('host-home', '') + '/' + DEFAULT_WORKSPACE_NAME)
    # An explicit false in the configuration stays false.
    for key in mode_defaults(settings):
        settings.setdefault(key, True)
    for key in LOCAL_PATHS | HOST_PATHS:
        if key in settings:
            path = Path(settings[key])
            # Never expand ~ or environment values against the wrong machine.
            settings[key] = str(path if path.is_absolute() else directory / path)
    if 'env-file' in settings:
        settings['env-file'] = [str(Path(v) if Path(v).is_absolute() else directory / v) for v in settings['env-file']]
    return settings


# Volume names of the default instance, in the order data, shell history, AI state.
DEFAULT_VOLUMES = ('devharbour_data', 'devharbour_history', 'devharbour_ai')
# Names that installations before the rename created. They stay in use while they exist.
LEGACY_VOLUMES = ('dashboard_data', 'ddash_zsh_data', 'dashboard_ai')
DEFAULT_INSTANCES = {'devharbour', 'devcontainer-dashboard'}
_VOLUME_EXISTS = {}


def volume_exists(name):
    """Report whether Docker has a volume with this name; an unreachable Docker counts as no."""
    if name not in _VOLUME_EXISTS:
        try:
            _VOLUME_EXISTS[name] = run(['docker', 'volume', 'inspect', name], capture=True, check=False).returncode == 0
        except CliError:
            _VOLUME_EXISTS[name] = False
    return _VOLUME_EXISTS[name]


def default_volumes():
    """Select each default volume: the old name only when it exists and the new name does not."""
    return tuple(old if not volume_exists(new) and volume_exists(old) else new
                 for new, old in zip(DEFAULT_VOLUMES, LEGACY_VOLUMES))


def resource_names(config):
    """Validate the instance and return its data, history and AI volume names without a Docker query."""
    name = config['instanceName']
    if not isinstance(name, str) or not re.fullmatch(r'[a-z0-9][a-z0-9_.-]{0,79}', name):
        raise CliError('Invalid instanceName')
    if not isinstance(config['restartPolicy'], str) or config['restartPolicy'] not in {'always', 'unless-stopped', 'on-failure', 'no'}:
        raise CliError('Invalid restartPolicy')
    return DEFAULT_VOLUMES if name in DEFAULT_INSTANCES else (name + '-data', name + '-history', name + '-ai')


def volume_names(config):
    """Return the volumes to deploy with: `resource_names`, but a default instance keeps old volumes that exist."""
    names = resource_names(config)
    return default_volumes() if config['instanceName'] in DEFAULT_INSTANCES else names


def default_dock_unsupported(config, settings):
    """Report whether local app viewing is on by default only, on a daemon that cannot run it.

    An explicit true is not checked here: the launcher then fails with its own diagnostic.
    """
    if not settings.get('local-service-dock') or 'local-service-dock' in config['settings']:
        return False
    result = run(['docker', 'info', '--format', '{{.OSType}}'], capture=True, check=False)
    return result.returncode != 0 or result.stdout.strip() != 'linux'


def launch_argv(config, settings, owner, fingerprint, config_path=None):
    """Translate typed data to the shared launcher's literal argv grammar."""
    data, history, ai = volume_names(config)
    arguments = ['bash', str(ROOT / 'run-dashboard.sh'), '--non-interactive']
    skip_dock = default_dock_unsupported(config, settings)
    for key, value in settings.items():
        if key in {'source-checkout', 'brain-public-screenshots', 'brain-public-recordings', 'brain-autogrant'} or (key == 'local-service-dock' and skip_dock):
            continue
        # The implied all-interfaces default applies only where local app viewing runs.
        if key == 'local-allow-wildcard-bindings' and key not in config['settings'] and (skip_dock or not settings.get('local-service-dock')):
            continue
        if key in BOOLEANS:
            if value:
                arguments.append('--' + key)
        elif key == 'env-file':
            for item in value:
                arguments.extend(['--env-file', item])
        else:
            arguments.extend(['--' + key, str(value)])
    if config_path is not None:
        path = Path(config_path).absolute()
        if path.parent.resolve() != path.parent or any(c in str(path) for c in ',\n\r'):
            raise CliError('Managed config path must be canonical and contain no commas or line breaks')
        arguments.extend(['--managed-config', str(path)])
    arguments.extend(['--managed-name', config['instanceName'], '--managed-owner', owner,
                      '--managed-fingerprint', fingerprint, '--managed-data-volume', data,
                      '--managed-history-volume', history, '--restart-policy', config['restartPolicy']])
    if config.get('source', {}).get('mode') == 'build' and config['source'].get('bundle'):
        from devharbour_source import verified_bundle
        arguments.extend(['--managed-app-bundle', str(verified_bundle(config['source'], settings['image']))])
    if 'ai-state-volume' not in settings:
        arguments.extend(['--ai-state-volume', ai])
    return arguments


def inspect(name):
    """Distinguish an absent container from unavailable/refused Docker access."""
    result = run(['docker', 'container', 'inspect', name], capture=True, check=False)
    if result.returncode:
        run(['docker', 'info'], capture=True)
        if 'no such' in result.stderr.lower():
            return None
        raise CliError('Cannot inspect configured container; check Docker permissions and name')
    try:
        return json.loads(result.stdout)[0]
    except (ValueError, IndexError, TypeError):
        raise CliError('Docker returned invalid container inspection') from None


def file_digest(path):
    """Hash sensitive inputs without storing their contents."""
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def desired_fingerprint(config, settings):
    """Track deployment settings and local secret/env changes, not runtime state."""
    value = {'config': config, 'resolved': settings, 'files': {}, 'settingsMountVersion': 1}
    for path in [settings.get('password-file'), *settings.get('env-file', [])]:
        if path:
            value['files'][path] = file_digest(path)
    return hashlib.sha256(json.dumps(value, sort_keys=True).encode()).hexdigest()


def wait_ready(name, timeout, settings):
    """Check the production listener and Docker socket separately inside the image."""
    probe = r"""
const http = require('node:http');
const request = (options, expected, body) => new Promise((resolve, reject) => {
 const r = http.get(options, s => { let text=''; s.on('data', b => text += b); s.on('end', () => s.statusCode === expected && (!body || text === body) ? resolve() : reject(new Error('Readiness check failed'))); });
 r.setTimeout(3000, () => r.destroy(new Error('Readiness timeout'))); r.on('error', reject);
});
Promise.all([
 request({host:'127.0.0.1',port:Number(process.env.PORT||3000),path:'/healthz'},200),
 request({host:'127.0.0.1',port:Number(process.env.PORT||3000),path:'/api/containers'},401),
 request({socketPath:'/var/run/docker.sock',path:'/_ping'},200,'OK')
]).catch(() => process.exitCode=1);
"""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        container = inspect(name)
        if not container or container.get('State', {}).get('Status') not in {'running', 'restarting', 'created'}:
            raise CliError('Instance exited before readiness; use devharbour logs')
        if container['State']['Status'] == 'running' and run(['docker', 'exec', name, 'runuser', '-u', settings['host-user'], '--', 'node', '-e', probe], capture=True, check=False).returncode == 0:
            if 'ssh-agent-socket' not in settings:
                return
            agent = run(['docker', 'exec', '--env', 'SSH_AUTH_SOCK=' + settings['ssh-agent-socket'], name, 'runuser', '-u', settings['host-user'], '--', 'ssh-add', '-l'], capture=True, check=False)
            if agent.returncode not in {0, 1}:
                raise CliError('Saved SSH agent is stale or inaccessible to the operator; select another SSH agent in Settings or in the configuration file, then run devharbour restart')
            if agent.returncode == 1:
                print('SSH agent is reachable but has no loaded identities.')
            return
        time.sleep(min(2, max(0, deadline - time.monotonic())))
    raise CliError('Readiness timed out (application and Docker checks); use devharbour logs')


def setup_code_path(path):
    """Return the private file that holds the digest of the one-time setup code."""
    return path.with_name(path.name + '.setup.json')


def write_setup_code(path):
    """Create a one-time setup code and store only its digest and expiry.

    The code lets the operator set the login password in the browser. DevHarbour
    removes the file when the code is used. The code itself is never stored.
    """
    code = secrets.token_urlsafe(32)
    atomic_json(setup_code_path(path), {'schemaVersion': 1, 'digest': hashlib.sha256(code.encode()).hexdigest(),
                                        'expiresAt': int(time.time()) + SETUP_CODE_SECONDS})
    return code


def setup_pending_path(path):
    """Return the marker that says the operator did not get a setup link yet."""
    return path.with_name(path.name + '.setup-pending')


def print_setup_link(path, settings):
    """Print the browser link that sets the login password. The code is in the URL fragment."""
    from devharbour_banner import status
    from devharbour_quickstart import address
    status('next', 'Open  ' + address(settings) + '/setup#' + write_setup_code(path))
    status('hint', 'This link sets your login password. It works once, for 24 hours.')
    status('hint', 'devharbour reset-password prints a new link.')


def deployed(container, fingerprint, applied):
    """Report whether this container already runs the desired settings.

    The container label records the settings at creation. Settings that apply
    without recreation advance only the private last-applied state, which names
    the exact container.
    """
    labels = container.get('Config', {}).get('Labels') or {}
    if labels.get(LABEL_FINGERPRINT) == fingerprint:
        return True
    return isinstance(applied, dict) and applied.get('containerId') == container['Id'] and applied.get('fingerprint') == fingerprint


def print_summary(config, settings, path):
    """Print non-secret choices, never env contents or credential values."""
    print('Config:', path)
    print('Instance:', config['instanceName'], '| restart policy:', config['restartPolicy'])
    for key in ['workspace', 'host-user', 'host-uid', 'host-gid', 'host-home', 'ssh-agent-socket', 'image', 'bind-address', 'port', 'origin']:
        if key in settings:
            print(key + ':', settings[key])
    print('Volumes:', ', '.join(volume_names(config)[:2] + (settings.get('ai-state-volume', volume_names(config)[2]),)))
    print('Enabled:', ', '.join(sorted(key for key in BOOLEANS if settings.get(key))) or 'none')
    if settings.get('tailscale-socket'):
        print('Tailscale: broad host tailscaled control is enabled')
    if settings.get('brain-funnel'):
        print('WARNING: Brain MCP will be public through Tailscale Funnel')
    if settings.get('brain-autogrant'):
        print('Brain: Autogrant is on; AI agents can grant themselves container and browser access')


def exposed(settings):
    """Identify settings widening access or granting host-network authority."""
    return {key: settings.get(key) for key in ['bind-address', 'origin', 'tailscale-socket', 'brain-funnel', 'brain-public-screenshots', 'brain-public-recordings', 'brain-autogrant', 'tailscale-allow-wildcard-bindings'] if settings.get(key) and not (key == 'bind-address' and settings[key] in {'127.0.0.1', '::1', 'localhost'})}


def manage(args, config, owner):
    """Read/control only the container carrying this configuration's ownership label."""
    if args.command == 'reset-password':
        print_setup_link(Path(args.config).absolute(), normalized(config, Path(args.config).absolute().parent))
        return
    container = inspect(config['instanceName'])
    if not container:
        print('Instance not created')
        return
    if (container.get('Config', {}).get('Labels') or {}).get(LABEL_OWNER) != owner:
        raise CliError('Container is not owned by this config; no action taken')
    name = config['instanceName']
    if args.command == 'status':
        print(name + ': ' + container['State']['Status'])
        try:
            settings = normalized(config, Path(args.config).absolute().parent)
            state_path = Path(args.config).absolute().with_name(Path(args.config).name + '.state.json')
            pending = not deployed(container, desired_fingerprint(config, settings), read_json(state_path) if state_path.exists() else None)
            print('Saved settings:', 'pending apply' if pending else 'match this deployment')
        except OSError:
            print('Saved settings: cannot compare input files; inspect them on the host')
    elif args.command == 'open':
        from devharbour_quickstart import open_browser
        state_path = Path(args.config).absolute().with_name(Path(args.config).name + '.state.json')
        state = read_json(state_path) if state_path.exists() else {}
        if not isinstance(state, dict) or not isinstance(state.get('deployment'), dict):
            raise CliError('No successfully applied URL is recorded. Use devharbour status and inspect the deployment.')
        open_browser(state['deployment'])
    elif args.command == 'restart':
        if not args.replace:
            confirm('Restart this exact instance? Its login sessions and DevHarbour-owned processes end.', args)
        current = inspect(name)
        if not current or current['Id'] != container['Id']:
            raise CliError('Container changed during review; retry')
        run(['docker', 'restart', container['Id']])
        print('Restarted.')
    elif args.command == 'logs':
        run(['docker', 'logs', '--tail', '200', name])
    else:
        run(['docker', 'stop', container['Id']])
        print('Stopped. Retained volumes and config unchanged. Restart policy:', config['restartPolicy'])
        if config['restartPolicy'] == 'always':
            print('With always, Docker starts this instance again after a daemon/host restart.')


def validate_volume_use(config, settings, args, container):
    """Refuse other containers' volumes and require explicit retained-data adoption."""
    volumes = volume_names(config)[:2] + (settings.get('ai-state-volume', volume_names(config)[2]),)
    current_id = container['Id'] if container else None
    attached = {mount.get('Name') for mount in container.get('Mounts', []) if mount.get('Type') == 'volume'} if container else set()
    for volume in volumes:
        users = run(['docker', 'ps', '--all', '--filter', 'volume=' + volume, '--format', '{{.ID}}'], capture=True).stdout.splitlines()
        if any(not current_id or not current_id.startswith(identifier) for identifier in users if identifier):
            raise CliError('Volume is attached to another container: ' + volume + '; stop and review that installation separately')
        found = run(['docker', 'volume', 'inspect', volume], capture=True, check=False)
        if found.returncode == 0 and volume not in attached and not args.adopt:
            raise CliError('Retained volume already exists: ' + volume + '; review --adopt to reuse it explicitly')


def ensure_instance(config, settings, args, owner, fingerprint, applied):
    """Reuse owned instances and require reviewed replacement/adoption; keep volumes."""
    name = config['instanceName']
    container = inspect(name)
    expected = getattr(args, 'expected_container', None)
    if expected is not None and (not container or container['Id'] != expected):
        raise CliError('Reviewed container changed before replacement; no action taken')
    if container:
        labels = container.get('Config', {}).get('Labels') or {}
        owned = labels.get(LABEL_OWNER) == owner
        if not owned and not (args.adopt and args.replace):
            raise CliError('Existing container is not owned by this config. Use a new instance name, or review --adopt --replace')
        if owned and deployed(container, fingerprint, applied) and not getattr(args, 'image_changed', False):
            if container['State']['Status'] not in {'running', 'restarting'}:
                run(['docker', 'start', name])
            return
        print('Container configuration requires replacement:', name)
        print('Current image:', container['Config'].get('Image'), '| requested:', settings['image'])
        print('Old fingerprint:', labels.get(LABEL_FINGERPRINT, 'unmanaged'), '| new:', fingerprint)
        previous = applied.get('deployment', {}) if applied else {}
        requested = {'instanceName': config['instanceName'], 'restartPolicy': config['restartPolicy'], **settings}
        print('Setting changes (previous -> requested):')
        for key in sorted(previous.keys() | requested.keys()):
            if previous.get(key) != requested.get(key):
                print(' ', key + ':', json.dumps(previous.get(key)), '->', json.dumps(requested.get(key)))
        previous_files = applied.get('inputDigests', {}) if applied else {}
        for source in [settings['password-file'], *settings.get('env-file', [])]:
            if previous_files.get(source) != file_digest(source):
                print(' Input file content changed:', source, '(values hidden)')
        print('Current mounts:', json.dumps([{k: m.get(k) for k in ['Type', 'Name', 'Source', 'Destination']} for m in container.get('Mounts', [])]))
        if not owned:
            expected = dict(zip(['/data', '/dashboard-history', '/dashboard-ai'], volume_names(config)[:2] + (settings.get('ai-state-volume', volume_names(config)[2]),)))
            actual = {m['Destination']: m.get('Name') for m in container.get('Mounts', []) if m.get('Type') == 'volume'}
            if any(actual.get(target) != volume for target, volume in expected.items()):
                raise CliError('Legacy volume mapping does not match desired volumes; adoption refused')
        validate_volume_use(config, settings, args, container)
        if not args.replace:
            confirm('Replace this exact container? Volumes stay; writable-layer data is lost', args)
        current = inspect(name)
        if not current or current['Id'] != container['Id']:
            raise CliError('Container changed during review; retry')
        run(['docker', 'stop', container['Id']])
        run(['docker', 'rm', container['Id']])
    else:
        validate_volume_use(config, settings, args, None)
        if args.adopt and not args.replace:
            confirm('Reuse these retained volumes for this config?', args)
    run(launch_argv(config, settings, owner, fingerprint, config_path=args.config))



def replace_branch_instance(config, settings, args, owner, fingerprint, timeout, progress):
    """Keep the exact old container until a reviewed branch replacement is ready."""
    name = config['instanceName']
    previous = inspect(name)
    if not previous or previous['Id'] != args.expected_container:
        raise CliError('Reviewed container changed before replacement; no action taken')
    validate_volume_use(config, settings, args, previous)
    backup = 'devharbour-rollback-' + previous['Id']
    if inspect(backup):
        raise CliError('A previous rollback container exists. Review it on the host before retrying.')
    old_id = previous['Id']
    try:
        run(['docker', 'stop', old_id])
        run(['docker', 'rename', old_id, backup])
        run(launch_argv(config, settings, owner, fingerprint, config_path=args.config))
        progress('health')
        wait_ready(name, timeout, settings)
        candidate = inspect(name)
        if not branch_candidate(candidate, owner, fingerprint, settings['image']):
            raise CliError('Unexpected container after branch readiness check')
    except Exception:
        progress('rollback')
        restore_branch_instance(name, old_id, owner, fingerprint, settings, timeout)
        progress('restored')
        raise
    return candidate['Id'], old_id


def branch_candidate(container, owner, fingerprint, image):
    """Identify only the candidate made for this update, not an unrelated container."""
    if not container or container.get('Image') != image:
        return False
    labels = container.get('Config', {}).get('Labels') or {}
    return labels.get(LABEL_OWNER) == owner and labels.get(LABEL_FINGERPRINT) == fingerprint


def restore_branch_instance(name, old_id, owner, fingerprint, settings, timeout):
    """Remove only the failed update candidate and restore the old container by ID."""
    current = inspect(name)
    if current and current['Id'] != old_id:
        if not branch_candidate(current, owner, fingerprint, settings['image']):
            raise CliError('The instance name is now occupied; restore the retained container on the host.')
        run(['docker', 'rm', '-f', current['Id']])
        current = None
    if not current:
        run(['docker', 'rename', old_id, name])
    run(['docker', 'start', old_id])
    wait_ready(name, timeout, settings)


def image_changed(name, image):
    """Report whether the container of this instance runs another image than the selected one."""
    container = inspect(name)
    selected = run(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], capture=True, check=False)
    if not container or selected.returncode or not selected.stdout.strip():
        return False
    return container.get('Image') != selected.stdout.strip()


def resume_as_new_command(args, config, settings, update):
    """Install the command files of the selected image and continue as that revision.

    The configuration is saved and the image is on this host, so the new revision
    continues with `start`. A published update continues with `update`, because
    only `update` replaces a container that runs an older image of the same name.
    A failed sync never stops the start: the installed command stays in use.
    """
    from devharbour_banner import status
    try:
        import devharbour_selfupdate
    except ImportError:
        # An installer older than this revision does not install the sync module.
        status('note', 'This installation cannot update the devharbour command from the image. Run the installer of this version one time.')
        return
    try:
        runtime = devharbour_selfupdate.sync(ROOT, settings['image'])
    except (devharbour_selfupdate.SyncError, OSError) as error:
        status('note', 'The devharbour command was not updated from the image: ' + str(error if isinstance(error, devharbour_selfupdate.SyncError) else error.strerror))
        return
    if runtime is None:
        return
    status('ok', 'Updated the devharbour command to the revision of the image (' + runtime.name + ')')
    published = config.get('source', {}).get('mode') != 'build'
    arguments = ['update' if update and published else 'start', '--config', args.config]
    for flag in ('non_interactive', 'replace', 'adopt', 'allow_exposure'):
        if getattr(args, flag):
            arguments.append('--' + flag.replace('_', '-'))
    devharbour_selfupdate.resume(runtime, arguments)


def main(*, apply_guard=None, progress=None, source_cache=None, branch_update=None):
    """Apply desired state; optional worker guard runs inside the shared CLI lock."""
    args = parser().parse_args()
    if args.version:
        print_version(args.config)
        return
    if args.command in {'start', 'apply'}:
        args.command = 'run'
    if sys.platform != 'linux' or sys.version_info < (3, 9):
        raise CliError('DevHarbour CLI requires Linux and Python 3.9+')
    path = Path(os.path.abspath(args.config))
    owner = hashlib.sha256(str(path).encode()).hexdigest()
    update = args.command == 'update'
    with config_lock(path):
        old, config = load_config(path)
        select_version(config, args)
        if update and old is None:
            raise CliError('No saved config; run devharbour first')
        if args.rebuild and config.get('source', {}).get('mode') != 'build':
            raise CliError('--rebuild requires a local build; select one with devharbour use --branch <ref>')
        if args.rebuild:
            config['source'].pop('bundle', None)
        if args.command in {'use', 'update'}:
            args.command = 'run'
        elif args.command == 'restart' and old is not None and pending_changes(config, path, owner):
            # Saved settings wait for recreation: restart applies them.
            print('Saved settings are not applied yet. Restart replaces the container to apply them.')
            args.command = 'run'
        if apply_guard is not None:
            args.expected_container = apply_guard(config)
        if branch_update is not None and (apply_guard is None or progress is None or source_cache is None):
            raise CliError('Branch updates require the reviewed worker.')
        if args.command in {'status', 'logs', 'stop', 'restart', 'open', 'reset-password'}:
            if old is None:
                raise CliError('No saved config; run devharbour first')
            if (args.replace and args.command != 'restart') or args.adopt or args.rebuild:
                raise CliError('This command changes nothing; --replace, --adopt and --rebuild belong to start, restart and use')
            resource_names(config)
            manage(args, config, owner)
            return
        import devharbour_env
        env_default = devharbour_env.default_path(path)
        if old is None and 'env-file' not in config['settings'] and env_default.is_file():
            # New setups pass the installer-created devcontainer environment by default.
            config['settings']['env-file'] = [str(env_default)]
        run(['docker', 'info'], capture=True)
        from devharbour_banner import show, status, short_path
        # The variable is set when a synced revision continues a start; see devharbour_selfupdate.
        if not os.environ.get('DEVHARBOUR_CLI_SYNCED'):
            show(sys.stdout, version_label(config))
        status('ok', 'Docker is running and your user can use it')
        pending = None
        if old is None and not REQUIRED <= config['settings'].keys():
            from devharbour_quickstart import quickstart
            pending = quickstart(sys.modules[__name__], config, args)
        elif not REQUIRED <= config['settings'].keys():
            raise CliError('The configuration file is incomplete: ' + ', '.join(sorted(REQUIRED - config['settings'].keys())) + ' missing in ' + str(path))
        if pending is not None:
            config['settings']['password-file'] = str(path.parent / ('password-' + secrets.token_hex(8)))
        validate_types(config['settings'])
        settings = normalized(config, path.parent)
        validate_types(settings)
        if 'health-timeout' in settings and not 1 <= settings['health-timeout'] <= 86400:
            raise CliError('health-timeout must be between 1 and 86400 seconds')
        validation = dict(settings)
        validation.pop('health-timeout', None)
        run(launch_argv(config, validation, owner, '0' * 64, config_path=path) + ['--validate-only'])
        for key in ['host-uid', 'host-gid']:
            if not 1 <= settings[key] <= 2147483647:
                raise CliError(key + ' must be a positive non-root ID')
        if pending is None:
            check_private(Path(settings['password-file']))
            if not Path(settings['password-file']).read_bytes().rstrip(b'\n'):
                raise CliError('Password file is empty')
        approval_state_path = path.with_name(path.name + '.state.json')
        approval_state = read_json(approval_state_path) if approval_state_path.exists() else {}
        if not isinstance(approval_state, dict) or not isinstance(approval_state.get('deployment', {}), dict):
            raise CliError('Invalid last-applied state; review it on the host')
        old_exposure = exposed(approval_state.get('deployment', {}))
        if any(old_exposure.get(key) != value for key, value in exposed(settings).items()) and not args.allow_exposure:
            # The operator reviews the saved settings before the approval.
            print_summary(config, settings, path)
            confirm('Approve the displayed remote-access/host-network settings?', args)
        if pending is not None:
            fd = os.open(settings['password-file'], os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, 'w') as stream:
                stream.write(pending + '\n')
            # The setup link is printed when DevHarbour is ready, also after a failed first start.
            atomic_json(setup_pending_path(path), {'schemaVersion': 1})
        if branch_update is None:
            atomic_json(path, config)
            status('ok', 'Saved the configuration in ' + short_path(path))
            if progress is not None:
                progress('image')
        if config.get('source', {}).get('mode') == 'build':
            from devharbour_source import prepare_branch_update, prepare_image, verified_bundle
            cache = source_cache or Path(os.environ.get('XDG_DATA_HOME', str(Path.home() / '.local/share'))) / 'devharbour/source'
            source = config['source']
            if branch_update is not None:
                selected = {'mode': 'build', 'ref': source['ref'], 'revision': branch_update}
                image, checkout, revision, bundle = prepare_branch_update(selected, cache, settings['image'], settings.get('platform'), progress)
                source = config['source'] = selected
                if bundle is not None:
                    source['bundle'] = str(bundle)
            elif source.get('bundle') and not args.rebuild:
                image, checkout, revision = settings['image'], Path(source['checkout']), source['revision']
                verified_bundle(source, image)
            else:
                source.pop('bundle', None)
                status('note', 'Preparing the DevHarbour image. The current instance keeps running.')
                image, checkout, revision = prepare_image(source, cache, settings.get('platform'), args.rebuild)
            settings['image'] = config['settings']['image'] = image
            source.update({'checkout': str(checkout), 'revision': revision})
            if branch_update is None:
                atomic_json(path, config)
            status('ok', 'Prepared DevHarbour from ' + str(source.get('ref', revision)) + ' (' + str(revision)[:12] + ')')
        if config.get('source', {}).get('mode') != 'build':
            if update or run(['docker', 'image', 'inspect', settings['image']], capture=True, check=False).returncode:
                status('note', 'Pulling ' + settings['image'] + '. This can take a minute.')
                run(['docker', 'pull', '--quiet', settings['image']], capture=True)
                status('ok', 'Pulled ' + settings['image'])
            else:
                status('ok', 'Image ' + settings['image'] + ' is on this host')
        if apply_guard is None:
            resume_as_new_command(args, config, settings, update)
        if update:
            # A newer image of the same name does not change the fingerprint.
            args.image_changed = image_changed(config['instanceName'], settings['image'])
            if not args.image_changed:
                status('ok', 'DevHarbour already runs the newest image')
        if branch_update is not None:
            # Builds can take minutes. Check inputs and identity again before stopping anything.
            apply_guard(old)
        fingerprint = desired_fingerprint(config, settings)
        state_path = path.with_name(path.name + '.state.json')
        applied = read_json(state_path) if state_path.exists() or state_path.is_symlink() else None
        if applied is not None and (not isinstance(applied, dict) or applied.get('schemaVersion') != 1 or not isinstance(applied.get('deployment', {}), dict) or not isinstance(applied.get('inputDigests', {}), dict)):
            raise CliError('Invalid last-applied state; inspect the private state file before retrying')
        execution = dict(settings)
        execution.pop('health-timeout', None)
        timeout = settings.get('health-timeout', 180)
        retained = None
        try:
            if progress is not None:
                progress('recreate')
            if branch_update is not None:
                container_id, retained = replace_branch_instance(config, execution, args, owner, fingerprint, timeout, progress)
            else:
                ensure_instance(config, execution, args, owner, fingerprint, applied)
                if progress is not None:
                    progress('health')
                wait_ready(config['instanceName'], timeout, settings)
                container_id = inspect(config['instanceName'])['Id']
        except CliError:
            message = ('The branch update did not pass readiness.' if branch_update is not None else
                       'Configuration is saved, but the instance is not confirmed ready.')
            print(message + ' Last-applied state is unchanged.', file=sys.stderr)
            raise
        if branch_update is not None:
            atomic_json(path, config)
        atomic_json(state_path, {'schemaVersion': 1, 'fingerprint': fingerprint, 'containerId': container_id, 'appliedAt': int(time.time()), 'deployment': {'instanceName': config['instanceName'], 'restartPolicy': config['restartPolicy'], **execution}, 'inputDigests': {source: file_digest(source) for source in [settings['password-file'], *settings.get('env-file', [])]}})
        if retained is not None and run(['docker', 'rm', retained], capture=True, check=False).returncode:
            print('The update is ready, but the previous stopped container needs host cleanup.', file=sys.stderr)
        address = settings.get('origin') or 'http://' + ('[::1]' if settings['bind-address'] == '::1' else '127.0.0.1' if settings['bind-address'] in {'0.0.0.0', '::'} else settings['bind-address']) + ':' + str(settings['port'])
        local = settings['bind-address'] in {'127.0.0.1', '::1'} and not settings.get('origin')
        status('ok', 'DevHarbour is running ' + ('on this computer only' if local else 'at ' + address))
        marker = setup_pending_path(path)
        if marker.exists():
            print_setup_link(path, settings)
            marker.unlink()
        else:
            status('next', 'Open  ' + address)
        status('hint', 'Commands: devharbour stop | restart | status | logs | open | update | use <version> | reset-password')


if __name__ == '__main__':
    try:
        main()
    except (CliError, OSError, ValueError, RuntimeError, KeyboardInterrupt, __import__('devharbour_source').SourceError, __import__('devharbour_env').EnvError) as error:
        # DevHarbour's own errors carry operator guidance without credentials.
        # Other errors may quote system details, so print a generic line.
        if isinstance(error, KeyboardInterrupt):
            print('\nSetup cancelled. Nothing was saved.', file=sys.stderr)
            sys.exit(130)
        own = (CliError, RuntimeError, __import__('devharbour_env').EnvError)
        print('ERROR:', str(error) if isinstance(error, own) and str(error) else 'Operation failed; check paths, permissions and prerequisites', file=sys.stderr)
        sys.exit(1)
