# Mockup: guided bootstrap

The behaviour is specified in [Guided bootstrap](../feature_specification_bootstrap.md#guided-bootstrap) and is implemented on desktop and mobile. It uses the Dev Bootstrap machine interface (`devbootstrap api`, schema 1), documented in `MACHINE_INTERFACE.md` in the Dev Bootstrap repository.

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

## Decisions

| Question                                                 | Decision                                                                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Where does guided setup start?                           | New workspace in the bootstrap strip. Guided setup on the mobile Dev Bootstrap page. Run command keeps presets. |
| Which version is the default?                            | The default branch of the solution, as Dev Bootstrap reports it.                                                |
| Which folder name is the default?                        | `defaults.destination_name`; add the version when that folder exists.                                           |
| What happens to files after a failure or a cancellation? | Dev Bootstrap keeps them. DevHarbour removes the folder only when the operator selects Remove folder.           |
| How does an installed tool without the API behave?       | Run command keeps working; Update enables guided setup.                                                         |

## Differences from the implementation

The mockup is the first design. The implementation changed these items:

- The bootstrap strip has no Pull button. Update is the only update action. The branch menu is the same menu as for repositories.
- The desktop dialog has a revised layout and revised input styling in the Configure step.
- The default branch is the first version choice and is labelled with its branch name.
- The mobile Dev Bootstrap page lists the guided runs, and the mobile screen asks before it removes a folder.

The screenshots in the [specification](../feature_specification_bootstrap.md#guided-bootstrap) show the implemented desktop dialog.
