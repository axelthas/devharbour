"""Keep the installed devharbour command at the revision of the selected image.

The DevHarbour image carries the files of the command in /app/scripts. After the
command prepares the selected image, it reads these files from the image, installs
them beside the other installed revisions and switches the `devharbour` wrapper to
them. The command then continues as the new revision. No file is downloaded, and no
code of the image runs during the copy: the files come from a container that is
created and never started.

The sync applies only to a command that the installer manages. A source checkout and
the copy inside the image never change themselves.
"""
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import stat
import subprocess
import sys
import tarfile
import tempfile

MARKER = '# devharbour-managed-command-v1'
RECORD = 'install.json'
IMAGE_DIRECTORY = '/app/scripts'
# The same names that the Dockerfile copies: the command, its schema and the launcher.
COMMAND_FILE = re.compile(r'devharbour[a-z_]*\.py|devharbour\.schema\.json|run-dashboard\.sh')
REQUIRED = ('devharbour.py', 'devharbour_selfupdate.py', 'devharbour.schema.json', 'run-dashboard.sh')
MAX_ARCHIVE = 32 * 1024 * 1024
MAX_FILE = 2 * 1024 * 1024
SYNCED = 'DEVHARBOUR_CLI_SYNCED'


class SyncError(RuntimeError):
    """A sync failure whose message is safe to show to the operator."""


def docker(arguments, timeout=120):
    """Run one literal Docker command and return its standard output as bytes."""
    try:
        result = subprocess.run(['docker', *arguments], stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=timeout, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise SyncError('Docker did not answer') from None
    if result.returncode:
        raise SyncError('Docker refused to ' + arguments[0] + ' for the selected image')
    return result.stdout


def image_files(image):
    """Read the command files of an image from a container that is never started."""
    container = docker(['create', image]).decode('ascii', 'replace').strip()
    if not re.fullmatch(r'[a-f0-9]{64}', container):
        raise SyncError('Docker returned an invalid container identity')
    try:
        archive = docker(['cp', container + ':' + IMAGE_DIRECTORY, '-'])
    finally:
        subprocess.run(['docker', 'rm', '--force', container], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    if len(archive) > MAX_ARCHIVE:
        raise SyncError('The command files of the image exceed the size limit')
    files = {}
    try:
        with tarfile.open(fileobj=io.BytesIO(archive), mode='r:') as bundle:
            for member in bundle.getmembers():
                # Accept only regular files directly in the directory, by an allowlisted name.
                parts = member.name.split('/')
                if len(parts) != 2 or not COMMAND_FILE.fullmatch(parts[1]):
                    continue
                if not member.isfile() or member.size > MAX_FILE:
                    raise SyncError('Invalid command file in the image: ' + parts[1])
                files[parts[1]] = bundle.extractfile(member).read()
    except (OSError, EOFError, tarfile.TarError):
        raise SyncError('Could not read the command files of the image') from None
    return files


def installation(root):
    """Return (data directory, command path) of an installer-managed command, or None."""
    data = root.parent
    record = data / RECORD
    if not (root / 'VERSION').is_file() or record.is_symlink() or not record.is_file():
        return None
    try:
        value = json.loads(record.read_text())
        command = Path(value['command'])
        info, wrapper = data.lstat(), command.lstat()
        managed = MARKER in command.read_text().splitlines()[:3]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    owned = info.st_uid == os.getuid() and wrapper.st_uid == os.getuid()
    if not command.is_absolute() or not owned or not stat.S_ISDIR(info.st_mode) or info.st_mode & 0o077 or not stat.S_ISREG(wrapper.st_mode) or not managed:
        return None
    return data, command


def identity(files):
    """Name a revision by the content of its files."""
    digest = hashlib.sha256()
    for name in sorted(files):
        digest.update(name.encode() + b'\0' + hashlib.sha256(files[name]).digest())
    return 'image-' + digest.hexdigest()[:20]


def publish(data, root, files):
    """Write the files as one new immutable revision directory and return it."""
    name = identity(files)
    runtime = data / name
    if runtime.exists() or runtime.is_symlink():
        if runtime.is_symlink() or any((runtime / item).is_symlink() or not (runtime / item).is_file() or (runtime / item).read_bytes() != content for item, content in files.items()):
            raise SyncError('An installed revision with the same name differs')
        return runtime
    staging = Path(tempfile.mkdtemp(prefix='.sync-', dir=data))
    try:
        for item, content in files.items():
            (staging / item).write_bytes(content)
            (staging / item).chmod(0o600)
        (staging / 'VERSION').write_text(name + '\n')
        # Keep the source provenance of the installation for on-demand builds.
        if (root / 'SOURCE.json').is_file() and not (root / 'SOURCE.json').is_symlink():
            shutil.copyfile(root / 'SOURCE.json', staging / 'SOURCE.json')
        staging.rename(runtime)
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    return runtime


def switch(command, runtime):
    """Atomically point the devharbour wrapper at a revision directory."""
    python = Path(sys.executable).absolute()
    descriptor, temporary = tempfile.mkstemp(prefix='.devharbour-', dir=command.parent)
    try:
        with os.fdopen(descriptor, 'w') as output:
            output.write('#!/bin/sh\n' + MARKER + '\nexec ' + shlex.quote(str(python)) + ' ' + shlex.quote(str(runtime / 'devharbour.py')) + ' "$@"\n')
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, 0o755)
        os.replace(temporary, command)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def sync(root, image):
    """Install the command files of the image when they differ from this revision.

    Return the new revision directory, or None when nothing changed. An image
    without this module keeps the installed command: a command without the sync
    could not follow the next image.
    """
    if os.environ.get(SYNCED):
        return None
    installed = installation(root)
    if installed is None:
        return None
    data, command = installed
    files = image_files(image)
    if any(name not in files for name in REQUIRED):
        return None
    if all((root / name).is_file() and (root / name).read_bytes() == content for name, content in files.items()):
        return None
    runtime = publish(data, root, files)
    switch(command, runtime)
    return runtime


def resume(runtime, arguments):
    """Replace this process with the new revision. The config lock ends with this process."""
    sys.stdout.flush()
    sys.stderr.flush()
    os.environ[SYNCED] = '1'
    os.execv(sys.executable, [sys.executable, str(runtime / 'devharbour.py'), *arguments])
