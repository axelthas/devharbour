/** Generate fixed Dev Containers configuration without reading the artifact tree. */
export function branchProfile({ image, workspace }) {
  if (!/^sha256:[a-f0-9]{64}$/.test(image)) throw new Error('Expected a pinned local image ID.');
  if (!/^devharbour-artifact-draft-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(workspace)) {
    throw new Error('Expected a DevHarbour draft volume name.');
  }
  return {
    name: 'DevHarbour artifact working copy',
    image,
    workspaceMount: `type=volume,source=${workspace},target=/app`,
    workspaceFolder: '/app',
    containerUser: 'node',
    remoteUser: 'node',
    updateRemoteUserUID: false,
    userEnvProbe: 'none',
    overrideCommand: true,
    init: true,
    containerEnv: { HOME: '/home/node', SOCKET_PATH: '/tmp/devharbour-app.sock' },
    mounts: ['type=volume,source=devharbour-editor,target=/opt/devharbour/editor,readonly'],
    runArgs: [
      '--network=none',
      '--read-only',
      '--cap-drop=ALL',
      '--security-opt=no-new-privileges:true',
      '--tmpfs=/tmp:rw,exec,nosuid,nodev,mode=1777',
      '--tmpfs=/home/node:rw,exec,nosuid,nodev,uid=1000,gid=1000,mode=0700'
    ],
    customizations: { vscode: { settings: { 'remote.autoForwardPorts': false } } }
  };
}
