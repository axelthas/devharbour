# Brimi agent chat mockup

Brimi is the pixel-puffin agent. His navigation item sits directly below Home, above the DevHarbour Apps section.

[Explore the interactive chat directions](https://app.clickup.com/9012329445/artifact/8cjuez5-136592?version=3). The selected direction is Prompt rather than Perch, with Brimi perched above the composer frame. The mockup also retains Perch and Log for comparison. This is a design prototype; its chat, containers and grants are simulated.

The desktop Prompt direction is implemented on `feat/brimi-agent-chat`.

## Mobile

[Explore the mobile mockup](https://app.clickup.com/9012329445/artifact/8cjuez5-136612?version=1). It shows three screens of one flow in the DevHarbour mobile app:

1. Start a chat: Brimi is the first tab, and he sits on the composer. Sending opens the session full screen, without the tab bar.
2. Choose where he works: Works in is a bottom sheet with a grant action on each row. Drag it down to close.
3. Approve on the go: permission asks have 44 px targets for Allow once, For this session, and Deny.

The composer keeps only the mode and Works in. The model and tool settings move to the session menu. Six tabs do not fit, so Brain moves into the host sheet. The mobile design is not implemented yet.

The earlier `lundi-agent.svg` is a historical concept and does not reflect the chosen name or navigation placement.
