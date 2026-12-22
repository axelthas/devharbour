# Brimi agent chat mockup

Brimi is the pixel-puffin agent. His navigation item sits directly below Home, above the other built-in apps (Terminal, Editor, Artifacts and Activity).

[Explore the interactive chat directions](https://app.clickup.com/9012329445/artifact/8cjuez5-136592?version=3). The selected direction is Prompt rather than Perch, with Brimi perched above the composer frame. The mockup also retains Perch and Log for comparison. This is a design prototype; its chat, containers and grants are simulated.

The desktop Prompt direction is implemented on `feat/brimi-agent-chat`.

## Mobile

[Explore the mobile mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-136612?version=3). It shows five screens:

1. Start a chat: Brimi is the first tab. Sending opens the session full screen, without the tab bar.
2. Choose where he works: Works in is a bottom sheet with a grant action on each row. Drag it down to close.
3. Brimi is thinking: an animated Brimi and thinking status appear inline in the conversation while he prepares an answer. Brimi no longer sits on the composer; running a command has a separate status.
4. Approve on the go: permission asks have 44 px targets for Allow once, For this session, and Deny.
5. One Containers tab: devcontainers, Compose stacks and standalone containers are in one list, grouped by type. A stack expands to show its services and their ports.

The composer has soft corners and keeps only the mode and Works in. The model and tool settings move to the session menu.

The tab bar has five tabs: Brimi, Containers, Workspaces, Terminals and Brain. Services is merged into Containers. The mobile design is implemented on `feat/brimi-mobile`. Browser session navigation preserves the running turn.

The earlier `lundi-agent.svg` is a historical concept and does not reflect the chosen name or navigation placement.
