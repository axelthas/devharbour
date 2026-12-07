# Mockup: guided bootstrap

The behaviour is proposed in [Guided bootstrap](../feature_specification_bootstrap.md#proposed-guided-bootstrap). It uses the Dev Bootstrap machine interface (`devbootstrap api`, schema 1), documented in `MACHINE_INTERFACE.md` in the Dev Bootstrap repository.

[`guided-bootstrap.html`](guided-bootstrap.html) is the design mockup. It is one static file. It loads no network resources and no application code. The implementation is the authority where the two differ. Versions, commits, project pins and timings are sample values.

## Open the mockup

1. Download the file from the branch.
2. Open it in a browser.
3. Use the bar at the top to select the view, the state, the theme and the design notes. The arrow keys move between states.

URL parameters select a state directly, for example `guided-bootstrap.html?view=mobile&state=review`:

| Parameter | Values                                                                                                                                  |
| --------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `view`    | `desktop` (default), `mobile`                                                                                                           |
| `state`   | `install`, `legacy`, `ready` (default), `solution`, `loading`, `configure`, `review`, `running`, `done`, `failed`, `stale`, `cancelled` |
| `theme`   | `dark` (default), `light`                                                                                                               |
| `menu`    | `ref` opens the version menu in `configure`                                                                                             |
| `tab`     | `projects` (default), `features`, `versions` in the desktop `configure` state                                                           |
| `notes`   | `0` hides the numbered design notes                                                                                                     |

## Interface mapping

| Step                 | Dev Bootstrap call          | Shown to the operator                               |
| -------------------- | --------------------------- | --------------------------------------------------- |
| Strip loads          | `catalog`                   | API support, solution list                          |
| Solution and version | `describe --solution --ref` | Refs, projects, pinned versions, features, defaults |
| Review               | `plan --request`            | Request, effects, warnings, plan ID                 |
| Run                  | `apply --plan`              | Phase and project events, stderr log, final event   |

## Open questions

| Question                                                 | Proposal in the mockup                                                                                |
| -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Where does guided setup start?                           | New workspace in the bootstrap strip and on the mobile Dev Bootstrap page. Run command keeps presets. |
| Which folder name is the default?                        | `defaults.destination_name`; add the version when that folder exists.                                 |
| What happens to files after a failure or a cancellation? | Dev Bootstrap keeps them. DevHarbour offers Remove folder; it never removes it silently.              |
| How does an installed tool without the API behave?       | Run command keeps working; Update enables guided setup.                                               |
