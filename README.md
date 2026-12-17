<img src="https://raw.githubusercontent.com/PVLPM/opencode-bastion/main/docs/images/logo.png" width="104" height="104" alt="OpenCode Bastion logo">

# OpenCode Bastion

A read-only view of the agents and local resources behind your current OpenCode
session, in Desktop and the TUI.

## Install

```sh
opencode plugin add opencode-bastion
```

## OpenCode 2.6 and later

This package serves OpenCode 2.4.x and 2.5.x. OpenCode 2.6 removed the GUI API
its Desktop half is built on and loads desktop plugins through the Psychoscript
contract instead, so Desktop on 2.6 and later needs a second package,
`opencode-bastion-gui`, which puts both modules back in Desktop on that
contract. Keep this one installed alongside it: the server part, the TUI and the
stored module settings stay here.

`opencode-bastion-gui` is not published yet. Until it is, Desktop loads it from
the `gui/` folder of this repository:

```sh
opencode-desktop --plugin-dir /absolute/path/to/repo/gui
```

Its [README](https://github.com/PVLPM/opencode-bastion/tree/main/gui) covers what
it draws, what it requires and the capability it asks for, and lists what 2.6
does not give it — a tool-level activity line among them.

## Features

### Agent Fleet

- **Agent Status pill.** It appears above the composer once the session has
  subagents. It shows the agent count and the most actionable state (needs you,
  failed, running). Clicking it opens the fleet.
- **Fleet panel.** The routed session's orchestrator and direct subagents appear
  as cards with status, live activity, duration, cost, context and changed
  lines. The card body opens the session; the disclosure shows the full task,
  model and usage.
- **Agent Lanes.** A timeline below the cards with one lane per agent, execution
  blocks, and a curve from each delegation to the child run it fed. Fit shows
  the whole session; Detail is a true time scale with zoom.
- **TUI.** The same sections in a session panel, with a text timeline. Open it
  with `Bastion: open Agent Fleet`.
- **On/off.** Turning Agent Fleet off removes the pill, panel, menu item and
  commands.

### Resource Monitor

- **Desktop.** A CPU and RAM line in the session header. Hover or focus to open
  two 60-second charts and the group breakdown.
- **TUI.** A CPU and RAM line in the prompt footer. `Bastion: Resource Monitor
  details` opens the same charts as text and the breakdown.
- **Groups.** OpenCode, Agent harnesses, MCP servers, Shared services and
  Unattributed. Rows show which process spawned which. Each process is counted
  once, in one group, so totals do not double-count, and Unattributed appears
  only when it has processes.
- **Remote MCP.** A configured remote server is one row with its name and
  `remote` where the local CPU and RAM numbers would be.
- **On/off.** Turning Resource Monitor off stops its collector and removes its
  readout.

## Demos

**Desktop**

<table>
  <tr>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/PVLPM/opencode-bastion/main/docs/images/agent-fleet.webp" alt="Agent Fleet in OpenCode Desktop" width="100%"><br>
      <strong>Agent Fleet</strong>
    </td>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/PVLPM/opencode-bastion/main/docs/images/resource-monitor.webp" alt="Resource Monitor in OpenCode Desktop" width="100%"><br>
      <strong>Resource Monitor</strong>
    </td>
  </tr>
</table>

<details>
<summary>TUI</summary>

<table>
  <tr>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/PVLPM/opencode-bastion/main/docs/images/agent-fleet-tui.webp" alt="Agent Fleet in the OpenCode TUI" width="100%"><br>
      <strong>Agent Fleet</strong>
    </td>
    <td align="center" width="50%">
      <img src="https://raw.githubusercontent.com/PVLPM/opencode-bastion/main/docs/images/resource-monitor-tui.webp" alt="Resource Monitor in the OpenCode TUI" width="100%"><br>
      <strong>Resource Monitor</strong>
    </td>
  </tr>
</table>

</details>

## Compatibility

| Module           | OpenCode Desktop | OpenCode TUI |
| ---------------- | ---------------- | ------------ |
| Agent Fleet      | 2.4.x, 2.5.x     | 2.4.x, 2.5.x |
| Resource Monitor | 2.4.x, 2.5.x     | 2.4.x, 2.5.x |

| Resource Monitor collector | Status       |
| -------------------------- | ------------ |
| Windows                    | verified     |
| macOS                      | tested in CI |
| Linux                      | tested in CI |

The supported `@opencode/plugin` range is `>=2.4.0 <2.6.0`; both surfaces were verified live
on OpenCode 2.4.6 and 2.5.1.

## Turn modules on or off

Both modules are on by default, and changes apply immediately.

- **Desktop:** open **Settings → Bastion** and use the **Agent Fleet** and
  **Resource Monitor** switches.
- **TUI:** run the palette command for the change:

  ```text
  Bastion: disable Agent Fleet
  Bastion: enable Agent Fleet
  Bastion: disable Resource Monitor
  Bastion: enable Resource Monitor
  ```

  The palette shows the action that applies now for each module.

The plugin stores the choice, so Desktop and the TUI see the same state and it
survives a restart.

## Privacy

Bastion is read-only and never starts, stops, approves or answers anything. The
only network request is the models.dev price table, fetched lazily when a cost
estimate needs it; Resource Monitor reads local process information only, and
nothing else leaves your machine.

## FAQ

**What does the `~` on a cost mean?**
OpenCode's recorded cost is used first. A loaded request that reports zero cost
is estimated from the host's model rates, or models.dev list prices, using that
request's model and context tier. `~` marks a value that includes estimates.
Cost covers the messages Bastion has loaded, so it can be incomplete.

**Why does a remote MCP server say "remote"?**
Resource Monitor measures processes on this machine. A remote MCP server runs
elsewhere, so its row has no local CPU or RAM to show.

**Does Bastion control agents?**
No. It is read-only. Cards open sessions, and controls only expand details or
change the view.

**What are "Shared services"?**
A local service found through a localhost endpoint in your OpenCode
configuration, but outside OpenCode's process tree. An example is a daemon other
tools also use. It is counted in the total, in its own group.

**Is CPU 100% one core?**
No. CPU is normalized to the whole machine, so 100% means all cores are busy,
like Task Manager. RAM is private memory, not RSS, so shared pages are not
counted twice.

## License

MIT. Provider logos: see `src/modules/agent-fleet/gui/logos/NOTICE.md`.
