"""Minimal local setup and lifecycle helpers for the DevHarbour host command.

Only startup configuration is inferred. An ambiguous host-agent state starts
DevHarbour without an agent; never import a forwarded SSH_AUTH_SOCK.
"""
import os
from pathlib import Path
import pwd
import secrets
import socket
import sys
import webbrowser


def port_is_free(port, host='127.0.0.1'):
    """Report whether a TCP port can be bound on the loopback address of this host."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        try:
            probe.bind((host, port))
        except OSError:
            return False
    return True


def free_port(preferred, taken=(), span=100):
    """Return the preferred port when it is free, otherwise the next free port above it."""
    for port in range(preferred, min(preferred + span, 65536)):
        if port not in taken and port_is_free(port):
            return port
    raise RuntimeError('No free port from ' + str(preferred) + ' to ' + str(preferred + span - 1) + '. Free a port and retry.')


def select_ports(settings):
    """Select the web port and the AI port for a first start, and report a moved port."""
    if 'port' not in settings:
        settings['port'] = free_port(3000, {settings.get('ai-port')})
        from devharbour_banner import status
        if settings['port'] != 3000:
            status('note', 'Port 3000 is in use by another program. DevHarbour uses port ' + str(settings['port']) + '.')
        else:
            status('ok', 'Port 3000 is free')
    if 'ai-port' not in settings:
        chosen = free_port(3002, {settings['port']})
        if chosen != 3002:
            settings['ai-port'] = chosen


def refresh_image(cli, config):
    """Pull the published image of a first start.

    A tag such as `latest` moves. A copy from an earlier installation can be on
    this host, and the command pulls an image only when it is absent. An old copy
    has no setup page, so the setup link of the first start then shows the login
    page. A failed pull is not an error here: the command reports a missing image
    later, and an existing copy is used with a note.
    """
    if config.get('source', {}).get('mode') == 'build':
        return
    from devharbour_banner import status
    image = config['settings'].get('image', cli.DEFAULTS['image'])
    status('note', 'Pulling ' + image + '. This can take a minute.')
    if cli.run(['docker', 'pull', '--quiet', image], capture=True, check=False).returncode == 0:
        status('ok', 'Pulled ' + image)
    elif cli.run(['docker', 'image', 'inspect', image], capture=True, check=False).returncode == 0:
        status('note', 'Could not pull ' + image + '. DevHarbour uses the copy on this host, which can be old.')


def quickstart(cli, config, args):
    """Fill in a first start without a question.

    The operator identity comes from the current user. The SSH agent is selected
    only when exactly one trusted host agent exists; otherwise DevHarbour starts
    without an agent. The first password is random, and the operator replaces it
    in the browser through a one-time setup link.
    """
    settings = config['settings']
    if Path('/.dockerenv').exists() or os.getuid() == 0:
        raise cli.CliError('The first start requires the non-root operator of the Docker host. On other hosts, write the configuration file first.')
    user = pwd.getpwuid(os.getuid())
    settings.setdefault('host-user', user.pw_name)
    settings.setdefault('host-uid', user.pw_uid)
    settings.setdefault('host-gid', user.pw_gid)
    settings.setdefault('host-home', str(Path(user.pw_dir).resolve()))
    if (settings['host-user'], settings['host-uid'], settings['host-gid'], settings['host-home']) != (user.pw_name, user.pw_uid, user.pw_gid, str(Path(user.pw_dir).resolve())):
        raise cli.CliError('Host identity differs from this operator. Correct the host settings in the configuration file.')
    if 'ssh-agent-socket' not in settings:
        found, _ = cli.discover_host_agents(user.pw_uid, settings['host-home'])
        if len(found) == 1:
            settings['ssh-agent-socket'] = found[0]['path']
        else:
            from devharbour_banner import status
            status('note', 'No SSH agent is connected: ' + ('none was found' if not found else 'more than one was found')
                   + '. Git over SSH is unavailable until you select an agent in Settings.')
    known = Path(settings['host-home']) / '.ssh/known_hosts'
    if known.is_file():
        settings.setdefault('ssh-known-hosts', str(known))
    select_ports(settings)
    settings.setdefault('bind-address', '127.0.0.1')
    settings.setdefault('host-name', socket.gethostname())
    settings.setdefault('ai-state-volume', cli.volume_names(config)[2])
    # The setup link needs the setup page of the current image, not of an old local copy.
    refresh_image(cli, config)
    if 'password-file' in settings:
        return None
    # Nobody knows this password. The setup link replaces it.
    args.first_run = True
    return secrets.token_urlsafe(32)


def address(settings):
    """Return the effective browser URL without credentials."""
    host = settings.get('bind-address', '127.0.0.1')
    host = '127.0.0.1' if host in {'0.0.0.0', '::'} else '[::1]' if host == '::1' else host
    return settings.get('origin') or 'http://' + host + ':' + str(settings.get('port', 3000))


def open_browser(settings):
    """Print the URL and ask a locally available browser to open it."""
    url = address(settings)
    print(url)
    if os.environ.get('DISPLAY') or os.environ.get('WAYLAND_DISPLAY'):
        webbrowser.open(url)
