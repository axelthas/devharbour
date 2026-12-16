"""Revision-pinned source and local-image preparation for the DevHarbour CLI.

No container replacement occurs here. Existing checkouts are never reset, cleaned
or switched. Git and Docker operations run only after the operator reviews setup.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

REPOSITORY = 'https://github.com/axelthas/devharbour.git'
ALLOWED_REMOTES = {REPOSITORY, REPOSITORY[:-4], 'git@github.com:axelthas/devharbour.git'}


class SourceError(RuntimeError):
    """A safe actionable source/build error."""


def command(argv, capture=True):
    """Run literal arguments and keep failing Git diagnostics out of credential output."""
    try:
        result = subprocess.run(argv, text=True, capture_output=capture, check=False)
    except OSError as error:
        raise SourceError('Cannot run ' + argv[0] + '; install the documented prerequisite.') from error
    if result.returncode:
        raise SourceError(argv[0] + ' failed. Check repository access, the selected ref and the output above; existing source was not reset.')
    return result.stdout.strip() if capture else ''


def installed_source(root):
    """Read non-secret provenance without requiring a checkout for published-image use."""
    metadata = root / 'SOURCE.json'
    if metadata.is_file():
        return json.loads(metadata.read_text())
    revision = command(['git', '-C', str(root), 'rev-parse', 'HEAD']) if (root.parent / '.git').exists() else 'main'
    return {'repository': REPOSITORY, 'revision': revision, 'ref': revision}


def validate_source(source):
    """Reject unsupported source keys, untrusted refs and bad persisted types."""
    if not isinstance(source, dict) or set(source) - {'mode', 'ref', 'checkout', 'revision', 'bundle'} or source.get('mode') not in {'published', 'build'}:
        raise SourceError('source must contain mode published/build and optional ref, checkout, revision and bundle.')
    for key in set(source) - {'mode'}:
        if not isinstance(source[key], str) or not source[key] or any(ord(char) < 32 for char in source[key]):
            raise SourceError('Invalid source ' + key)
    if 'ref' in source and (source['ref'].startswith('-') or '..' in source['ref'] or not re.fullmatch(r'[a-zA-Z0-9_./-]+', source['ref'])):
        raise SourceError('Select a branch, tag or full commit SHA, not an option or ref expression.')
    if 'revision' in source and not re.fullmatch(r'[a-f0-9]{40}', source['revision']):
        raise SourceError('source.revision must be a full commit SHA.')
    if 'bundle' in source and not {'checkout', 'revision'} <= source.keys():
        raise SourceError('An app bundle requires a pinned build source.')


def clean_checkout(path, expected=None):
    """Verify ownership, origin, clean content and optional revision without altering files."""
    if path.is_symlink() or not path.is_dir() or path.stat().st_uid != os.getuid():
        raise SourceError('Source checkout must be an owned real directory: ' + str(path))
    actual = Path(command(['git', '-C', str(path), 'rev-parse', '--show-toplevel'])).resolve()
    if actual != path.resolve() or command(['git', '-C', str(path), 'remote', 'get-url', 'origin']) not in ALLOWED_REMOTES:
        raise SourceError('Source is not the expected DevHarbour repository.')
    if command(['git', '-C', str(path), 'status', '--porcelain', '--untracked-files=normal']):
        raise SourceError('Source checkout has local changes. Commit them or choose a new managed checkout; it will not be reset.')
    revision = command(['git', '-C', str(path), 'rev-parse', 'HEAD'])
    if expected and revision != expected:
        raise SourceError('Existing source revision differs from the selected revision; choose a separate checkout.')
    return revision


def acquire(source, cache):
    """Reuse verified immutable source or clone the requested ref into a new directory."""
    validate_source(source)
    ref = source.get('revision') or source.get('ref', 'main')
    if source.get('checkout'):
        checkout = Path(source['checkout'])
        revision = clean_checkout(checkout, source.get('revision'))
        selected = command(['git', '-C', str(checkout), 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}'])
        if selected != revision:
            raise SourceError('Selected ref is not checked out; existing checkout was left untouched.')
        return checkout, revision
    cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    if cache.is_symlink() or cache.stat().st_uid != os.getuid() or cache.stat().st_mode & 0o077:
        raise SourceError('Source cache must be owned, not a symlink, and mode 0700.')
    if re.fullmatch(r'[a-f0-9]{40}', ref) and (cache / ref).exists():
        checkout = cache / ref
        return checkout, clean_checkout(checkout, ref)
    staging = Path(tempfile.mkdtemp(prefix='.clone-', dir=cache))
    try:
        command(['git', 'clone', '--no-checkout', '--filter=blob:none', REPOSITORY, str(staging)], capture=False)
        command(['git', '-C', str(staging), 'fetch', '--depth', '1', 'origin', ref], capture=False)
        revision = command(['git', '-C', str(staging), 'rev-parse', 'FETCH_HEAD'])
        if source.get('revision') and revision != source['revision']:
            raise SourceError('The fetched commit differs from the approved revision.')
        command(['git', '-C', str(staging), 'checkout', '--detach', revision], capture=False)
        clean_checkout(staging, revision)
        destination = cache / revision
        if destination.exists():
            clean_checkout(destination, revision)
        else:
            staging.rename(destination)
        return destination, revision
    finally:
        if staging.exists():
            shutil.rmtree(staging)


def branch_tip(ref):
    """Resolve a branch in the canonical remote, with no prompts or cached refs."""
    validate_source({'mode': 'build', 'ref': ref})
    explicit = ref.startswith('refs/heads/')
    if re.fullmatch(r'[a-f0-9]{40}', ref) or (ref.startswith('refs/') and not explicit):
        raise SourceError('Select a named branch to track, not a tag or commit.')
    key = ref if explicit else 'refs/heads/' + ref
    patterns = [key] if explicit else [key, 'refs/tags/' + ref]
    try:
        result = subprocess.run(['git', 'ls-remote', '--exit-code', REPOSITORY, *patterns],
                                text=True, capture_output=True, timeout=8,
                                env={**os.environ, 'GIT_TERMINAL_PROMPT': '0'}, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        raise SourceError('Cannot read the branch tip. Check GitHub access and retry.') from error
    match = re.fullmatch(r'([a-f0-9]{40})\t' + re.escape(key), result.stdout.strip())
    if result.returncode or not match:
        raise SourceError('The selected ref is not an unambiguous branch on GitHub. Select the branch in Version and try again.')
    return match[1]


def runtime_inputs(checkout, revision):
    """Hash every tracked entry except the explicitly app-only and documentation paths."""
    entries = command(['git', '-C', str(checkout), 'ls-tree', '-r', '-z', revision])
    app_paths = ('src/', 'static/', 'docs/', 'specification/', 'tasks/')
    docs = {'README.md', 'ARCHITECTURE.md', 'AGENTS.md'}
    retained = []
    for entry in filter(None, entries.split('\0')):
        metadata, path = entry.split('\t', 1)
        if metadata.startswith(('100644 ', '100755 ')) and (path in docs or path.startswith(app_paths)):
            continue
        retained.append(entry)
    return hashlib.sha256('\0'.join(retained).encode()).hexdigest()


def image_metadata(image):
    """Read labels from an exact locally available image without pulling anything."""
    return json.loads(command(['docker', 'image', 'inspect', '--format', '{{json .Config.Labels}}', image])) or {}


def can_reuse_image(checkout, revision, image):
    """Require bundle support and the same runtime contract as the exact image."""
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', image):
        return False
    labels = image_metadata(image)
    if labels.get('devharbour.app-bundle') != '1':
        return False
    fingerprint = labels.get('devharbour.runtime-inputs')
    if not fingerprint:
        # A prior CLI may have built the first capable image without the fingerprint label.
        original = labels.get('org.opencontainers.image.revision', '')
        baseline = checkout.parent / original
        if not re.fullmatch(r'[a-f0-9]{40}', original) or not baseline.is_dir():
            return False
        clean_checkout(baseline, original)
        fingerprint = runtime_inputs(baseline, original)
    return fingerprint == runtime_inputs(checkout, revision)


def bundle_location(checkout, revision, image):
    """Derive the only permitted bundle path from managed source and image identity."""
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', image) or not re.fullmatch(r'[a-f0-9]{40}', revision):
        raise SourceError('An app bundle requires a pinned image ID and commit.')
    checkout = Path(checkout)
    if checkout.name != revision:
        raise SourceError('An app bundle requires a managed source checkout.')
    return checkout.parent / '.bundles' / image[7:] / revision


def verified_bundle(source, image):
    """Validate the persisted bind source before passing it to the launcher."""
    expected = bundle_location(source['checkout'], source['revision'], image)
    if (source.get('bundle') != str(expected) or not expected.is_absolute() or expected.resolve() != expected
            or not expected.is_dir() or expected.stat().st_uid != os.getuid() or expected.stat().st_mode & 0o077
            or any(not (expected / name).is_file() or (expected / name).is_symlink()
                   for name in ('server.js', 'index.js'))):
        raise SourceError('The managed app bundle is missing or invalid. Rebuild the selected branch from Settings or the host.')
    return expected


def build_bundle(checkout, revision, image):
    """Compile an immutable archive using the runtime image, without Docker build or host access."""
    destination = bundle_location(checkout, revision, image)
    source = {'checkout': str(checkout), 'revision': revision, 'bundle': str(destination)}
    if not destination.exists():
        destination.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        if destination.parent.resolve() != destination.parent or any(c in str(destination) for c in ',\n\r'):
            raise SourceError('The app bundle cache path is unsafe.')
        with tempfile.TemporaryDirectory(prefix='.bundle-', dir=destination.parent) as temporary:
            root = Path(temporary)
            archive, output = root / 'source.tar', root / 'output'
            output.mkdir(mode=0o700)
            command(['git', '-C', str(checkout), 'archive', '--format=tar', '-o', str(archive), revision])
            # Do not pass the dashboard's environment or entrypoint to build code.
            command(['docker', 'run', '--rm', '--pull=never', '--network=none', '--cap-drop=ALL',
                     '--security-opt=no-new-privileges:true', '--user', f'{os.getuid()}:{os.getgid()}',
                     '--env', 'HOME=/tmp', '--entrypoint', '/bin/sh',
                     '--mount', f'type=bind,source={archive},target=/source.tar,readonly',
                     '--mount', f'type=bind,source={output},target=/output', image, '-ec',
                     'mkdir /tmp/source; cd /tmp/source; tar -xf /source.tar; '
                     'cp -R /app/node_modules .; npm run build; npm run build:server; '
                     'test -s build/server.js; test -s build/index.js; cp -R build/. /output/'], capture=False)
            output.rename(destination)
    return verified_bundle(source, image)


def prepare_branch_update(source, cache, image, platform, progress):
    """Prepare the exact reviewed revision and choose the safest compatible deployment path."""
    checkout, revision = acquire(source, cache)
    if can_reuse_image(checkout, revision, image):
        progress('bundle')
        bundle = build_bundle(checkout, revision, image)
        return image, checkout, revision, bundle
    progress('image')
    image, checkout, revision = prepare_image({**source, 'checkout': str(checkout)}, cache, platform)
    return image, checkout, revision, None


def prepare_image(source, cache, platform=None, rebuild=False):
    """Build a pinned image before any container is stopped; reuse an existing image by default."""
    checkout, revision = acquire(source, cache)
    identity = revision[:16] + ('-' + platform.replace('/', '-') if platform else '')
    image = 'devharbour-local:' + identity
    present = subprocess.run(['docker', 'image', 'inspect', image], capture_output=True, check=False).returncode == 0
    if present and not rebuild:
        provenance = command(['docker', 'image', 'inspect', '--format', '{{ index .Config.Labels "org.opencontainers.image.revision" }}', image])
        if provenance != revision:
            raise SourceError('Cached image provenance differs. Use --rebuild explicitly; the running container was not changed.')
    runner_dir = checkout / 'integrations' / 'artifact-runner'
    runner_tree = command(['git', '-C', str(checkout), 'rev-parse', revision + ':integrations/artifact-runner']) if (runner_dir / 'Dockerfile').is_file() else None
    runner = 'devharbour-app-runner-local:' + runner_tree + ('-' + platform.replace('/', '-') if platform else '') if runner_tree else None
    platform_args = ['--platform', platform] if platform else []
    if runner:
        runner_present = subprocess.run(['docker', 'image', 'inspect', runner], capture_output=True, check=False).returncode == 0
        if runner_present and not rebuild:
            runner_revision = command(['docker', 'image', 'inspect', '--format',
                                       '{{ index .Config.Labels "devharbour.runner-tree" }}', runner])
            if runner_revision != runner_tree:
                raise SourceError('Cached app runner provenance differs. Use --rebuild explicitly; the running container was not changed.')
        if rebuild or not runner_present:
            command(['docker', 'buildx', 'build', '--load', '--tag', runner,
                     '--label', 'devharbour.runner-tree=' + runner_tree,
                     *platform_args, str(runner_dir)], capture=False)
    if runner and present and not rebuild:
        paired_runner = command(['docker', 'image', 'inspect', '--format',
                                 '{{ index .Config.Labels "devharbour.artifact.runner" }}', image])
        # Repair images built before the launcher embedded the matching companion reference.
        present = paired_runner == runner
    if rebuild or not present:
        arguments = ['docker', 'buildx', 'build', '--load', '--tag', image,
                     '--label', 'org.opencontainers.image.revision=' + revision,
                     '--label', 'devharbour.runtime-inputs=' + runtime_inputs(checkout, revision), *platform_args]
        if runner:
            arguments += ['--build-arg', 'DEVHARBOUR_APP_RUNNER_IMAGE=' + runner]
        command(arguments + [str(checkout)], capture=False)
    image_id = command(['docker', 'image', 'inspect', '--format', '{{.Id}}', image])
    if not re.fullmatch(r'sha256:[a-f0-9]{64}', image_id):
        raise SourceError('Docker did not return the built image identity; no container will be changed.')
    return image_id, checkout, revision
